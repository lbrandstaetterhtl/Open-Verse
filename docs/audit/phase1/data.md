# Phase 1 – Bereich DATA: Datenabfluss und Datenschutz

Stand: Branch `claude/loving-mccarthy-2qremi`, Prüfung am 2026-12-22.
Testserver: Port 5175, Datenbank `ovp1_data` (PostgreSQL, `run-dev.sh`, Produktionsmodus, `TRUST_PROXY=true`).
Für die SQLite-Punkte (DATA-5, DATA-8) lief derselbe Server kurz mit `USE_SQLITE=true` und einer eigenen
SQLite-Datei im Scratchpad (`…/scratchpad/phase1/data/sqlite/data.db`, ebenfalls Port 5175, danach gestoppt).
Testskripte: `/tmp/claude-0/s/125366839560/scratchpad/phase1/data/e1-*.ts … e9b-*.ts` (Client aus `tests/e2e/client.ts`,
WebSocket mit `ws`, eigene X-Forwarded-For-Adressen `198.18.175.x`, Benutzernamen mit Präfix `dx…`).
Geprüfte Rollen: anonym, normale Benutzer, Shadow-gebannter Benutzer, Community-Owner/-Mitglied/gekicktes Mitglied,
Admin ohne Gruppe, Admin nur mit `logs`, Admin nur mit `tickets`, Owner.

Zusammenfassung: 0 Critical, 0 High, 5 Medium, 7 Low – alle 12 bestätigt.

---

## Findings

### [DATA-1] „Privates Konto“ verbirgt Beiträge und Kommentare nur auf der Profilseite – Feed, Beitragsansicht und Kommentarlisten liefern sie anonym aus
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Ort:** `server/routes/users.ts:44-48` (einzige Prüfung), `server/utils/community-access.ts:87-91` (`canViewPost`), `server/utils/community-access.ts:106-112` (`filterVisiblePosts`), `server/routes/posts.ts:235-241`, `server/routes/posts.ts:288-319`, `server/routes/posts.ts:472-492`
- **Code:**
  ```ts
  // users.ts:44-48 – nur die Profil-Unterrouten /posts, /comments, /liked nutzen das
  const canSeeContentOf = (req: Request, user: User) => !user.isPrivate || !!viewerOf(req);
  // community-access.ts:88-90 – die zentrale Regel kennt private Profile nicht
  export async function canViewPost(req: Request, post: PostLike): Promise<boolean> {
    if (!(await canViewCommunity(req.user, post.communityId))) return false;
    return !(await shadowHiddenAuthors(req, [post.authorId])).has(post.authorId);
  }
  ```
- **Angriff:** (anonym) Benutzerin `alice` setzt im Profil „Privates Konto“ (UI: „Only members can see your content.“ /
  „Log in to see the posts, comments and likes of this account.“), schreibt einen Beitrag und kommentiert bei `bob`.
  Anonym: `GET /api/users/alice/posts|comments|liked` → 403 `PRIVATE_PROFILE` (wie versprochen), aber
  `GET /api/posts` enthält Alices Beitrag mit Titel/Text/Autor, `GET /api/posts/<aliceId>` → 200 mit vollem Inhalt
  und Autor-Objekt (inkl. `bio`, `location`), `GET /api/posts/<bobPost>` und `GET /api/posts/<bobPost>/comments` liefern
  Alices Kommentar mit Benutzername (Skript `e1-private-profile.ts`).
- **Auswirkung:** Was die Oberfläche als „nur für Mitglieder“ verspricht, ist für Suchmaschinen/Scraper ohne Konto
  vollständig abrufbar; nur die Profil-Unterseite ist geschützt.
- **Ursache:** Die Privat-Regel ist nur lokal in `users.ts` umgesetzt, nicht in der zentralen Sichtbarkeitsregel
  (`canViewPost`/`filterVisiblePosts`/`filterVisibleComments`/`filterShadowHidden`), die alle anderen Lesewege nutzen.
- **Fix:** Regel „Autor privat ⇒ nur angemeldete Betrachter“ zentral in `community-access.ts` ergänzen
  (`canViewPost`, `filterVisiblePosts`, `filterVisibleComments` und eine Kommentar-Variante für
  `GET /api/posts/:id` + `GET /api/posts/:postId/comments`, die Kommentare privater Autoren für Anonyme ausblendet);
  `canSeeContentOf` in `users.ts` durch diese zentrale Regel ersetzen. Alternativ den UI-Text auf das tatsächliche
  Verhalten ändern.

### [DATA-2] Hochgeladene Dateien: ohne Zugriffskontrolle, öffentlich cachebar und nie gelöscht (private Communities, gelöschte Beiträge, alte Avatare, gelöschte Konten)
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Ort:** `server/index.ts:89-109` (Auslieferung), `server/storage/content-storage.ts:253-277` (`deletePost` ohne Datei), `server/routes/reports.ts:120-126`, `server/routes/admin.ts:320-350` (Kontolöschung), `server/auth.ts:630-637` + `server/routes/users.ts:405-450` (Avatar-Wechsel), `server/db-maintenance/account-data.ts:47-87`
- **Code:**
  ```ts
  // server/index.ts:89-108 – vor Session/Ban-Check, keine Prüfung, wer die Datei sehen darf
  app.use("/uploads", (req, res, next) => { …
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      next();
    }, express.static(uploadsDir, { index: false, redirect: false, dotfiles: 'ignore', fallthrough: false }));
  ```
- **Angriff:**
  1. (Mitglied/Ex-Mitglied/jeder mit dem Link) Mitglied `mia` postet ein Bild in eine private Community.
     `GET /uploads/<datei>` **anonym** → 200, `Content-Type: image/png`, `Cache-Control: public, max-age=31536000, immutable`
     (`e3-private-community.ts`), während `GET /api/posts/<id>` für Nicht-Mitglieder 404 ist.
  2. Der Owner löscht den Beitrag (`DELETE /api/posts/3` → 204) – die Datei bleibt anonym abrufbar (200) (`e4-deletion.ts`).
  3. `zed` lädt einen Avatar hoch und ersetzt ihn: der alte Avatar bleibt abrufbar (200); nach `DELETE /api/admin/users/<zed>`
     ist auch der aktuelle Avatar weiter abrufbar (200).
- **Auswirkung:** Medien privater Communities sind für jeden mit der URL (gekickte Mitglieder, weitergeleitete Links,
  geteilte Caches/CDNs wegen `public`) dauerhaft abrufbar; „gelöschte“ Beiträge, ersetzte Profilfotos und Fotos
  gelöschter Konten bleiben öffentlich und unbegrenzt gespeichert (Lösch-/Speicherbegrenzungspflicht). Dateinamen
  (`<ms-Zeitstempel>-<Math.random()*1e9>`) sind nicht praktisch erratbar – das Leck setzt Kenntnis der URL voraus.
- **Ursache:** Statische Auslieferung ohne Bezug zum Beitrag/zur Community; kein Code entfernt Dateien
  (kein `unlink` in `server/storage/*`, `deletePost`, Report-Auflösung, Admin-Löschung, Profil-Update).
- **Fix:** Zentral eine Funktion `deleteUploadFile(name)` (Pfad nur im Upload-Ordner) und sie in `deletePost`
  (beide DB-Zweige), beim Ersetzen von `avatarUrl/coverUrl/profilePictureUrl` und in `purgeAccountData` (Avatar, Cover,
  Medien der Beiträge, Theme-Hintergründe `theme-bg-u<id>-*`) aufrufen; ein Aufräumjob für verwaiste Dateien.
  Medien von Beiträgen privater Communities über eine Route ausliefern, die `canViewPost` prüft, mit
  `Cache-Control: private, no-store` (oder signierte, kurzlebige URLs); `public, immutable` nur für öffentliche Medien.

### [DATA-3] Benachrichtigungen geben Inhalte privater Communities an Nicht-Mitglieder weiter (Erwähnungen, gekickte/gebannte Autoren) – per API und WebSocket
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Ort:** `server/services/notification-service.ts:43-78` (`notify`, keine Sichtbarkeitsprüfung), `server/services/notification-service.ts:83-108` (`notifyMentions`), `server/routes/comments.ts:40-57`, `server/routes/posts.ts:225`, `server/routes/posts.ts:449-459`
- **Code:**
  ```ts
  // comments.ts:40-50 – Post-Autor bekommt den Kommentartext, egal ob er die Community noch sehen darf
  if (post.authorId && post.authorId !== comment.authorId) {
      await notificationService.notify({ userId: post.authorId, actorId: comment.authorId, type: "comment_post",
          postId: post.id, commentId: comment.id, preview: comment.content.slice(0, 100), … });
  }
  // notification-service.ts:91-99 – jeder erwähnte Name wird benachrichtigt, mit 100 Zeichen Vorschau
  const user = await storage.getUserByUsername(username);
  if (user && user.id !== actorId && !notifiedUserIds.has(user.id)) {
    await this.notify({ userId: user.id, actorId, type: …, preview: content.slice(0, 100), … });
  ```
- **Angriff:** (Nicht-Mitglied / gekicktes Mitglied als Empfänger)
  1. `dave` (Owner der privaten Community) kommentiert einen Beitrag dort mit `@eve …`. `eve` (nie Mitglied, `GET /api/posts/3` → 404)
     erhält `mention_comment` mit `preview: "@eve look: the secret plan is XYZ …"` in `GET /api/notifications` **und** als
     WebSocket-Frame `{"type":"notification","data":{…"preview":…}}`.
  2. `mia` postet in der privaten Community und wird gekickt (`GET /api/posts/3` für `mia` → 404). Danach kommentiert und
     liked `dave` den Beitrag: `mia` erhält `comment_post` mit dem Kommentartext und `like_post` mit dem Beitragstitel – per
     REST und WebSocket (`e3-private-community.ts`). Gleiches gilt für aus der Community gebannte Autoren
     (`banUserFromCommunity` entfernt die Mitgliedschaft).
- **Auswirkung:** Texte anderer Mitglieder einer privaten Community gehen an Personen, die die Community nicht sehen dürfen
  (gekickte/gebannte Ex-Mitglieder lesen weiter mit). Bei Erwähnungen gelangt fremder Community-Inhalt nach außen, obwohl
  das Ziel den Beitrag nicht öffnen kann.
- **Ursache:** `notify()` prüft nur Präferenzen und Shadow-Ban, nicht ob der Empfänger den referenzierten Beitrag sehen darf.
- **Fix:** In `NotificationService.notify` zentral: hat die Payload `postId`, den Beitrag laden und für den Empfänger
  `canViewCommunity(recipient, post.communityId)` (und künftig DATA-1-Regel) prüfen; sonst keine Benachrichtigung.
  `notifyMentions` nutzt `notify`, ist damit mit abgedeckt (betrifft `routes/comments.ts:42,54`, `routes/posts.ts:225,451`).

### [DATA-4] Videos werden byteweise gespeichert – Standortdaten (GPS) und andere Metadaten bleiben öffentlich abrufbar
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Ort:** `server/utils/file-upload.ts:75-79`, `server/routes/posts.ts:164-185`
- **Code:**
  ```ts
  // file-upload.ts:76-79
  const ext = path.extname(filepath).toLowerCase();
  if (!['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext)) {
      return; // not an image (videos are only signature-checked)
  }
  ```
- **Angriff:** (Benutzer lädt eigenes Handyvideo hoch, Angreifer = beliebiger anonymer Betrachter) MP4 mit `moov/udta/©xyz`
  = `+53.5511+009.9937/` als Beitrag hochgeladen (201). `GET /uploads/<datei>.mp4` anonym: Bytes identisch mit dem Upload,
  GPS-String enthalten (`e6-video-meta.ts`).
- **Auswirkung:** Aufnahmeort (oft Wohnort), Gerät und Aufnahmezeit von Videos sind für jeden abrufbar, obwohl Bilder bewusst
  von EXIF befreit werden (SEC-003) – Nutzer erwarten dasselbe für Videos.
- **Ursache:** Metadaten-Bereinigung nur für Bilder.
- **Fix:** Videos beim Upload remuxen und Metadaten entfernen (z. B. `ffmpeg -i in -map_metadata -1 -map_chapters -1 -c copy out`,
  zusätzlich `udta`/`meta`-Boxen verwerfen) oder Videos ablehnen, bis das umgesetzt ist.

### [DATA-5] SQLite-Modus: Shadow-Bans wirken nicht – Inhalte und Benachrichtigungen Shadow-gebannter Konten sind für alle sichtbar
- **Schweregrad:** Medium
- **Status:** Bestätigt (SQLite-Modus, `USE_SQLITE=true`)
- **Ort:** `server/storage/user-storage.ts:33-47`, `:52-69`, `:109-127` (Zeilen roh mit `snake_case`-Spalten), Prüfungen auf `isShadowBanned` in `server/utils/community-access.ts:76-77,137`, `server/routes/users.ts:42,157,217,246,280`, `server/services/notification-service.ts:50`, `server/routes/notifications.ts:33`
- **Code:**
  ```ts
  // user-storage.ts:36-46 – SQLite: SELECT * gespreizt, nur 5 Felder umbenannt; is_shadow_banned bleibt snake_case
  const user = sqlite.prepare("SELECT * FROM users WHERE id = ?").get(id);
  return { ...user, emailVerified: Boolean(user.email_verified), isAdmin: …, verified: …, isPrivate: …, createdAt: … };
  // community-access.ts:76-77 – liest das camelCase-Feld, das es im SQLite-Zweig nicht gibt
  return new Set(authors.filter((u: any) => !!u.isShadowBanned).map((u: any) => u.id));
  ```
- **Angriff:** (anonym / beliebiger Benutzer) SQLite-Server: Benutzer postet, Owner setzt Shadow-Ban (`POST /api/admin/bans` → 200,
  Admin-Liste zeigt `isShadowBanned: 1`). Anonym `GET /api/posts/<id>` → 200, Beitrag im Feed anderer Benutzer → `true`,
  `GET /api/users/<name>/posts` anonym → 1 Beitrag (`e9-sqlite.ts`).
- **Auswirkung:** Auf SQLite-Installationen ist Shadow-Ban wirkungslos (Beiträge, Kommentare, Likes, Zähler, Benachrichtigungen
  des gebannten Kontos erreichen alle). Nebenbei fehlen dort `displayName`/Avatar in allen `toPublicUser`-Antworten.
- **Ursache:** Die SQLite-Zweige geben Rohzeilen statt des Drizzle-Typs `User` zurück; die Sichtbarkeitslogik liest camelCase.
- **Fix:** Eine zentrale Abbildung `rowToUser()` (alle Spalten → camelCase) in `user-storage.ts` für jeden SQLite-Pfad
  (`getUser`, `getUserByUsername`, `getUserByEmail`, `getUsersByIds`, `createUser`, `updateUserProfile`, `updateUserPassword`,
  `getFollowers`, `getFollowing`, `getMutualFollowers`, `searchUsers`) und ein Test, der Shadow-Bans in beiden DB-Modi prüft.

### [DATA-6] Kontolöschung: Personenbezogene Log-Zeilen überleben (Warteschlangen-Race, Beschreibungen mit Benutzernamen)
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/services/activity-logger.ts:37-71` (Warteschlange, Flush nach 2 s), `server/routes/admin.ts:320-361`, `server/db-maintenance/account-data.ts:53-61`, z. B. `server/routes/users.ts:88`, `server/routes/posts.ts:441`, `server/routes/comments.ts:119`
- **Code:**
  ```ts
  // account-data.ts:58-61 – löscht/anonymisiert nur, was zum Zeitpunkt der Transaktion schon in der Tabelle steht;
  // fremde Zeilen verlieren target_label, aber nicht die Beschreibung
  await exec(tx, sql`DELETE FROM activity_logs WHERE user_id = ${id}`);
  await exec(tx, sql`UPDATE activity_logs SET target_label = NULL, old_value = NULL, new_value = NULL
    WHERE lower(target_type) = 'user' AND target_id = ${idText}`);
  // users.ts:88
  description: `Folgt nun User ${targetUser.username}`,
  ```
- **Angriff:** (Admin mit `logs`; Datenbestand) `quinn` erstellt einen Beitrag, unmittelbar danach löscht ein Admin das Konto
  (`e4b-deletion-logs.ts`). Danach in `activity_logs`: Zeile `post.create` mit `user_id`, `user_username`, `user_email`,
  `ip_address`, `user_agent` des gelöschten Kontos (gleicher Zeitstempel wie die Lösch-Zeile → nach dem Purge eingefügt);
  Zeile von `rory` „Folgt nun User <quinn>“; die Lösch-Zeile selbst mit `target_label = <quinn>`. Im ersten Lauf
  (`e4-deletion.ts`) blieben so 7 Zeilen des gelöschten Kontos inkl. E-Mail, IP, User-Agent.
- **Auswirkung:** E-Mail, IP, User-Agent und Name gelöschter Konten bleiben bis zur Retention (Standard 90 Tage, `0` = nie)
  gespeichert und für Admins mit `logs` sichtbar (Name, maskierte IP); die Löschzusage von `account-data.ts` gilt nicht vollständig.
- **Ursache:** Der In-Memory-Puffer wird vor dem Purge nicht geleert/gefiltert; Beschreibungen enthalten Klartextnamen.
- **Fix:** Vor `purgeAccountData` den Puffer flushen und danach Einträge mit `userId === id` verwerfen (oder Purge nach dem Flush
  wiederholen); in Beschreibungen keine Namen, sondern `targetType/targetId` speichern und Namen erst bei der Anzeige auflösen;
  `user_email` gar nicht erst in `activity_logs` schreiben (siehe DATA-12).

### [DATA-7] Gelöschte Inhalte bleiben in Benachrichtigungs-Vorschauen sichtbar; „Löschen“ von Benachrichtigungen archiviert nur
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/storage/content-storage.ts:253-277,354-366` (keine Benachrichtigungen), `server/routes/admin.ts:321-323` (nur `user_id`, nicht `actor_id`), `server/storage/notification-storage.ts:261-277`, `server/routes/messages.ts:51-57`
- **Code:**
  ```ts
  // admin.ts:322-323 – Benachrichtigungen, die das gelöschte Konto ausgelöst hat, bleiben
  await tx.delete(sql`notifications` as any).where(sql`user_id = ${userId}`);
  await tx.delete(sql`messages` as any).where(or(sql`sender_id = ${userId}`, sql`receiver_id = ${userId}`));
  // notification-storage.ts:270-276 – "Alle löschen" setzt nur archived = 1
  await db.update(notifications).set({ archived: 1 }).where(eq(notifications.userId, userId));
  ```
- **Angriff:** (Empfänger) `zed` kommentiert bei `yul` und schreibt ihm eine DM. `zed` löscht den Kommentar (204) → `yul` sieht in
  `GET /api/notifications` weiter `preview: "zed comment …"`. Admin löscht `zed` (Nachrichten beider Seiten werden gelöscht) →
  `yul` sieht weiter `new_message` mit `preview: "zed private dm …"` und `comment_post` mit dem gelöschten Kommentar
  (`e4-deletion.ts`). Ebenso blieb die `@eve`-Vorschau nach Löschung des privaten Beitrags (`e3`).
- **Auswirkung:** Gelöschte Kommentare, per Report entfernte Inhalte und DMs gelöschter Konten bleiben (100 Zeichen) dauerhaft
  gespeichert und sichtbar; vom Benutzer „gelöschte“ Benachrichtigungen bleiben unbegrenzt in der Datenbank.
- **Ursache:** Löschpfade für Beiträge/Kommentare/Konten berücksichtigen `notifications.post_id/comment_id/actor_id` nicht.
- **Fix:** In `deletePost`/`deleteComment` (beide DB-Zweige) Benachrichtigungen mit dieser `post_id`/`comment_id` löschen oder
  `preview` leeren; in der Kontolöschung zusätzlich `actor_id = id` behandeln (löschen oder `preview`/`actor_id` leeren);
  archivierte Benachrichtigungen per Retention (DATA-12) endgültig löschen.

### [DATA-8] SQLite-Modus: Sitzungen gelöschter Konten bleiben gespeichert; Löschung läuft ohne Transaktion und meldet 500
- **Schweregrad:** Low
- **Status:** Bestätigt (SQLite-Modus) – Lead 26
- **Ort:** `server/db-maintenance/account-data.ts:81-84`, `server/routes/admin.ts:320-366`
- **Code:**
  ```ts
  // account-data.ts:82-84
  if (!isSqlite()) {
    await exec(tx, sql`DELETE FROM "session" WHERE sess LIKE …`);
  }
  // admin.ts:320 – async-Callback; better-sqlite3 wirft "Transaction function cannot return a promise"
  await db.transaction(async (tx) => { … });
  ```
- **Angriff:** (Datenbestand) SQLite-Server, `DELETE /api/admin/users/<id>` → **500**, Server-Log
  `"Transaction function cannot return a promise"`; trotzdem ist die `users`-Zeile weg (Löschung lief ohne Transaktion weiter),
  die Session-Zeile mit `passport.user = <gelöschte id>` liegt weiter in `sessions` bis zum Ablauf (24 h) (`e9b-sqlite-session.ts`).
  Die Sitzung ist nicht mehr nutzbar (`deserializeUser` findet den Benutzer nicht).
- **Auswirkung:** Personenbezogene Sitzungsdaten bis 24 h nach der Löschung; die nicht-atomare Löschung kann bei einem Fehler
  halb gelöschte Konten hinterlassen, und der Admin sieht „fehlgeschlagen“, obwohl gelöscht wurde.
- **Ursache:** SQLite-Zweig im Purge ausgelassen; asynchrone Transaktion mit dem synchronen SQLite-Treiber.
- **Fix:** Für SQLite `DELETE FROM sessions WHERE json_extract(sess, '$.passport.user') = ?`; Kontolöschung für SQLite als
  synchrone Transaktion (z. B. `sqlite.transaction(() => …)()` mit den Storage-Aufrufen) umsetzen.

### [DATA-9] Shadow-Ban ist erkennbar: Lesestatus der DMs (für den Gebannten) und „folgt dir“ ohne Follower-Eintrag (für andere)
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/storage/message-storage.ts:14-15,114-125`, `server/routes/messages.ts:80-87`, `server/routes/users.ts:361-366`
- **Code:**
  ```ts
  // message-storage.ts:15 – zurückgehaltene Nachricht erscheint dem Absender dauerhaft als ungelesen
  const forViewer = (m) => (Number(m.read) === WITHHELD ? { ...m, read: 0 } : m);
  // users.ts:364 – ungefiltert, während Zähler/Listen Shadow-Konten auslassen
  storage.isFollowing(user.id, viewer.id),
  ```
- **Angriff:**
  1. (Shadow-gebannter Benutzer) `carol` und `dan` schreiben `bob` (gegenseitiges Folgen). `bob` öffnet beide Chats.
     `dan` sieht seine Nachricht mit `read: 1`, `carol` ihre mit `read: 0` – dauerhaft (`e2-shadow.ts`).
  2. (beliebiger Benutzer) `carol` folgt `dan`. Auf `carol`s Profil sieht `dan` `isFollowingBack: true`, in `GET /api/followers`
     und in seinem Follower-Zähler fehlt `carol`, und er bekommt keine Benachrichtigung (`e7-shadow-follow.ts`).
- **Auswirkung:** Der Gebannte kann den Shadow-Ban per API zuverlässig erkennen (Lesestatus wird in der UI nicht angezeigt,
  ist aber in jeder Antwort enthalten); Dritte erkennen ihn an der Inkonsistenz.
- **Ursache:** Lesestatus des Empfängers wird an den Absender ausgeliefert; `isFollowingBack` nutzt nicht den Shadow-Scope.
- **Fix:** `read` nur für empfangene Nachrichten ausliefern (die UI nutzt den Lesestatus des Absenders nicht) und
  `isFollowingBack` mit derselben Shadow-Regel wie Zähler/Listen berechnen (`visibleAccount`).

### [DATA-10] Admin-Logs: CSV-Export ohne Schwärzung; Recht `logs` liefert Volltext gelöschter Beiträge und privater Community-Kommentare
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/routes/admin.ts:496-505` (CSV) vs. `:507` (JSON), `server/routes/posts.ts:373-383` (`oldValue: post`), `server/routes/comments.ts:66-76` (`newValue: comment`), `server/routes/comments.ts:155-165` (`oldValue: comment`)
- **Code:**
  ```ts
  // admin.ts:498-501 – Beschreibung und Ziel roh, während JSON redactText/maskIp anwendet
  l.id, l.createdAt, l.userUsername || …, l.action, l.category,
  [l.targetType, l.targetLabel || l.targetId].filter(Boolean).join(" "), l.description, l.severity, l.status,
  ```
- **Angriff:** (Admin nur mit `logs`) Ein Benutzer meldet einen Beitrag mit Grund „contact me at reporter.private@example.org …“.
  `GET /api/admin/logs/export?limit=200` (JSON): `Teilt mit: spam, contact me at [email] f`; mit `format=csv`:
  `…contact me at reporter.private@example.org f` (`e5-staff.ts`). `GET /api/admin/logs` liefert in `oldValue` von
  `post.delete` den vollständigen Text eines vom Autor gelöschten Beitrags und in `newValue` von `comment.create` den Volltext
  eines Kommentars aus einer privaten Community.
- **Auswirkung:** Die bewusst eingebaute Schwärzung (E-Mails/IPs) lässt sich per CSV umgehen; das Log hält vom Autor gelöschte
  Inhalte bis zu 90 Tage (bei Retention 0 unbegrenzt) im Volltext vor.
- **Ursache:** CSV-Zweig ruft `redactText` nicht auf; Inhalte werden als `oldValue/newValue` geloggt statt nur IDs.
- **Fix:** CSV-Spalten über dieselbe Funktion wie `toAdminLogRow` bauen (`redactText` für Beschreibung/Ziel); bei
  `post.*`/`comment.*` nur IDs, Kategorie und Länge loggen, keinen Inhalt.

### [DATA-11] Jeder Admin – auch ohne Gruppenrecht – liest alle privaten Communities (Beiträge, Kommentare, Mitglieder)
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/utils/community-access.ts:5,11-19,33-34,72`
- **Code:**
  ```ts
  export const isStaff = (user: any) => !!user && (user.role === "owner" || user.role === "admin");
  …
  if (isStaff(user)) return true;   // canViewCommunity – unabhängig von admin_groups
  ```
- **Angriff:** (Admin ohne Gruppe) `GET /api/posts?communityId=<privat>` → Titel und Text der Beiträge;
  `GET /api/communities/<id>/members` → 200 (`e5-staff.ts`).
- **Auswirkung:** Das Rechtesystem (z. B. Admin nur für `analytics`) schränkt den Zugriff auf private Community-Inhalte nicht ein;
  Zugriffe werden nicht protokolliert.
- **Ursache:** Sichtbarkeit hängt nur an der Rolle, nicht an einer Berechtigung.
- **Fix:** Staff-Sicht auf private Communities an ein Recht binden (z. B. `reports` oder neues `communities`) über
  `userHasPermission`, und Zugriffe von Staff auf private Inhalte ins Activity-Log schreiben.

### [DATA-12] Speicherfristen: Retention deckt nur Activity-Logs/Anomalien/Sessions/Tokens ab; viele personenbezogene Tabellen wachsen unbegrenzt
- **Schweregrad:** Low
- **Status:** Bestätigt (Code + DB-Abfragen)
- **Ort:** `server/db-maintenance/retention.ts:46-63`, `server/services/activity-logger.ts:84,166`, `server/services/metrics-service.ts:10-36`, `server/storage/notification-storage.ts:261-277`, `server/storage/support-storage.ts:158-169,303-320`, `server/logger/index.ts:141-191`
- **Code:**
  ```ts
  // retention.ts:50-62 – alles, was gelöscht wird
  DELETE FROM "activity_logs" … ; DELETE FROM "anomaly_events" … ;
  DELETE FROM "session" WHERE "expire" < now(); DELETE FROM "verification_tokens" WHERE "expires_at" < …
  ```
- **Angriff:** (Datenbestand) Nicht von der Retention erfasst: `notifications` (inkl. archivierter, mit DM-/Kommentar-Auszügen),
  soft-gelöschte `tickets`/`ticket_comments` (`deleted_at`), `bans` mit IP und Geräte-ID (auch abgelaufene),
  `bulk_action_logs`, `auto_punishment_executions`, `alert_history`, `system_metrics` (pro API-Request eine Zeile; im Test
  88 Zeilen nach wenigen Minuten; `endpoint` nur App-Pfade, keine Benutzernamen gefunden), Upload-Dateien (DATA-2),
  Logdateien (`logs/*.log`: Rotation nur nach Größe, 5 alte Dateien je Name, kein Alterslimit; enthalten IPs, Benutzernamen,
  User-Agents). Zusätzlich speichert jede `logFromRequest`-Zeile `user_email`, obwohl keine Admin-Ansicht sie nutzt.
- **Auswirkung:** Personenbezogene Daten (IPs, Geräte-IDs, Nachrichtenauszüge, E-Mails) werden ohne Frist gehalten;
  `system_metrics` wächst unbegrenzt (Speicher/Performance, Lead 18).
- **Ursache:** Retention-Job kennt nur vier Tabellen.
- **Fix:** Retention zentral um die genannten Tabellen erweitern (archivierte Benachrichtigungen, abgelaufene/aufgehobene Bans
  nach Frist ohne IP/Geräte-ID, soft-gelöschte Tickets, `system_metrics` aggregieren/löschen, Bulk/Execution-Logs);
  Logdateien zusätzlich nach Alter löschen; `user_email` nicht mehr in `activity_logs` schreiben.

---

## Geprüft und sauber

- **Öffentliches Benutzerobjekt:** `toPublicUser` ist eine Allowlist ohne E-Mail, Hash, `isShadowBanned`, `isFrozen`, `freezeReason`, `adminGroupId`, `isAdmin`, `emailVerified` (`server/utils/public-user.ts:6-18`); verwendet in Profil, Suche, Follower/Following, Post-Autor, Mutual Followers (`server/routes/users.ts:138,148,334,371,379`, `server/routes/posts.ts:266`). Test: anonyme Profil-/Post-Antworten ohne diese Felder (`e1`, `e2`).
- **Eigenes Konto:** `toSelfUser` ergänzt nur E-Mail, `emailVerified`, `isFrozen`, `frozenUntil`, Admin-Gruppe – kein `isShadowBanned`, kein Hash (`server/utils/public-user.ts:21-31`); Test `/api/user` des Shadow-gebannten Kontos ohne Ban-Hinweis (`e2`). `deserializeUser` entfernt das Passwort (`server/auth.ts:315`).
- **Benachrichtigungs-Akteur:** nur `id, username, displayName, avatarUrl, profilePictureUrl` (`server/storage/notification-storage.ts:149-170`); WS-Push nur `id, username, profilePictureUrl` (`server/services/notification-service.ts:133-150`); System-Benachrichtigungen ohne Staff-Namen (`server/routes/notifications.ts:22-37`).
- **Community-Mitglieder/Bans/Anfragen:** nur `id, username, bio, profilePictureUrl` bzw. `username` (`server/storage/community-storage.ts:298-325,482-505,563-580`); Mitgliederliste privater Communities nur für Mitglieder/Staff (`server/routes/communities.ts:514`). Community-Reports ohne IP/Melder/Bearbeiter für Nicht-Staff (`server/routes/communities.ts:547-553`).
- **Private Community-Beiträge per REST:** Feed (`community_id IS NULL` ohne Filter, `content-storage.ts:178-183`), Detail, Kommentare, Profil-Listen, Liked/Saved filtern über `canViewCommunity`/`hiddenCommunityIds`; Test: Nicht-Mitglied und gekicktes Mitglied → 404 (`e3`).
- **WebSocket-Frames:** `new_post`/`new_comment` nur IDs, private Communities nur an Mitglieder/Staff, Shadow-Autoren nur an Autor/Staff/Shadow (`server/utils/community-access.ts:131-153`); `new_report` nur ID an Staff mit `reports` (`server/routes/reports.ts:71-78`). Test: Nicht-Mitglied `eve` bekam keinen `new_post`/`new_comment`-Frame des privaten Beitrags (`e3`, nur die Erwähnung → DATA-3).
- **Direktnachrichten:** nur Konversation des Aufrufers (`server/storage/message-storage.ts:101-111`), Zustellung nur an Empfänger; zurückgehaltene Nachrichten Shadow-gebannter Absender erscheinen beim Empfänger nicht und zählen nicht (`message-storage.ts:103,136`; Test `e2`: `bob` sieht `[]`). DMs werden nicht ins Activity-Log geschrieben.
- **Interne Ticket-Kommentare:** nur Owner sehen/ändern sie (`server/storage/support-storage.ts:216-236`, `server/services/ticket-service.ts:315`); Test: Ersteller und Admin mit `tickets` sehen sie nicht, PATCH → 404; Ersteller sieht keine Staff-IDs/-Namen (`e8`).
- **Shadow-Ban-Benachrichtigungen/Zähler:** Aktionen Shadow-gebannter Akteure erzeugen keine Benachrichtigungen, Zähler/Listen lassen sie aus (`server/services/notification-service.ts:48-54`, `server/storage/user-storage.ts:426-508`) – im PostgreSQL-Modus; Ausnahmen DATA-5/DATA-9.
- **Fehlermeldungen:** `sendInternalError` und `globalErrorHandler` liefern nie Meldung/Stack (`server/utils/http-errors.ts:42-46`, `server/middleware/error-handler.ts:53-58`); Tests mit kaputtem JSON, 1,1 MB Body, `%00`, `%ff%fe`, Pfad-Traversal unter `/uploads` → nur generische JSON-Fehler ohne Interna.
- **Logdateien und Konsole:** `redact()` entfernt Query-Parameter, Secrets, Bodies und maskiert E-Mails (`server/logger/redact.ts:9-89`); Konsole gepatcht (`server/logger/index.ts:578-596`); Dateirechte 0640/0750 (beobachtet `-rw-r-----`, `drwxr-x---`). Eigene Testeinträge in `logs/*.log` und Server-Stdout: keine E-Mails, Hashes, CSRF-/Session-Tokens, DM- oder Beitragstexte gefunden (nur Benutzernamen, IPs, Pfade, UA „node“ – siehe Fristen DATA-12).
- **Admin-Logansichten:** `toAdminLogRow` maskiert IP, entfernt UA/E-Mail/Session/Fingerprint, schwärzt E-Mails/IPs in Texten (`server/utils/redact.ts:88-117`); Test JSON-Export → `[email]` (Ausnahme CSV → DATA-10). Anomalien maskiert (`server/routes/monitoring.ts:99-109`).
- **Reports:** Melder-IP wird nicht mehr gespeichert (`server/storage/content-storage.ts:645-649`, `security-storage.ts:57`); Admin-Liste maskiert Altbestände (`server/routes/admin.ts:183-187`).
- **Kontolöschung (PostgreSQL):** Sessions des Kontos werden gelöscht (Spalte `sess` ist `text`, LIKE-Muster greift; DB-Abfrage nach Löschung: 0 Zeilen), Logs/Anomalien/Bans/Tokens/Themes/Saved werden bereinigt (`server/db-maintenance/account-data.ts:53-84`) – Ausnahmen DATA-6/7.
- **Secrets at rest:** Verifikations-Tokens nur als SHA-256 (`server/db-maintenance/token-hash.ts`), `smtp_password` AES-256-GCM (`server/db-maintenance/secret-box.ts`), sensible Settings in der API maskiert (`server/routes/admin.ts:518-521`); Session enthält nur einen gekürzten SHA-256 des Hashes (`server/utils/password-hash.ts:57-59`).
- **Gespeicherte Beiträge („Merken“)** nur für den Benutzer selbst (`server/routes/users.ts:290-298`); Follower/Following-Listen nur eigene (`server/routes/users.ts:134-153`).
- **Staff-Antworten:** `/api/admin/users` ohne Passwort-Spalte (`server/routes/admin.ts:83,101`); E-Mail, Moderationsstatus und volle IPs/Geräte-IDs nur hinter `users` bzw. `security` – fachlich beabsichtigt.

## Nicht geprüft

- **Inhalte an externe Dienste** (SendGrid-Mail, Groq-KI): ohne API-Schlüssel nicht auslösbar; nur Code gelesen (`server/utils/email.ts`, Topic geht an Groq).
- **Produktive Logwege** (Docker `json-file`, Reverse-Proxy-Logs/-Caches, CDN-Verhalten bei `Cache-Control: public`): nicht Teil der lokalen Umgebung.
- **Client-Speicher** (`localStorage`/`sessionStorage`) und Browser-Darstellung: Bereich UI.
- **Retention-Lauf mit echten Altdaten**: Job erst 2 min nach Start; Logik gelesen, Wirkung durch bestehende Tests `tests/e2e/exposure.db.test.ts` abgedeckt, nicht erneut ausgeführt.
- **Stress-Test-Routen** (`/api/security/stress-test`): Last auf gemeinsamem Rechner vermieden; keine personenbezogenen Ausgaben im Code gesehen.
- **Neon-/Split-Rollen-Betrieb** (`DB_APP_PASSWORD`): nicht konfiguriert.
