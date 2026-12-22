# Phase 1 – AUTHZ-USER: Autorisierung aller Nicht-Staff-Routen

Bereich: Posts, Kommentare, Reaktionen, Merken, Meldungen (Nutzerseite), Benutzer/Profile/Folgen, Communities
(inkl. Moderatorrechte, private Communities, Einladungen, Beitrittsanfragen, Bans, Moderator-Ernennung), Nachrichten,
Benachrichtigungen + Einstellungen, Themes + Hintergrund-Uploads, Tickets (Nutzerseite), KI-Generator.

Gelesen (vollständig): `server/routes/{posts,comments,reports,users,communities,messages,notifications,themes,tickets,ai}.ts`,
`server/storage/*.ts`, `server/utils/{community-access,params,permissions,public-user,post-extras}.ts`,
`server/middleware/{auth,ban-check}.ts`, `server/services/{ticket-service,notification-service}.ts`,
`server/auth.ts` (Profil-Routen 587–700), `server/index.ts:86-110`, `shared/validation.ts`, Ausschnitte aus `shared/schema.ts`,
`server/routes/admin.ts` (Reports-Liste, Ban-Route) und den relevanten Client-Komponenten
(`client/src/pages/communities/mod-panel.tsx`, `community-page.tsx`, `client/src/components/post/post-card.tsx`,
`client/src/pages/feed/post-view.tsx`, `client/src/staff/pages/dashboard.tsx` Reports-Teil, Profilseiten).

Testumgebung: eigene DB `ovp1_user`, Server auf Port 5173 (`run-dev.sh 5173 ovp1_user`, Produktionsmodus, Postgres).
Testskripte: `/tmp/claude-0/s/125366839560/scratchpad/phase1/authz-user/probe.mts` (≈190 Aufrufe),
`probe2.mts`, `probe3.mts`; Ausgaben in `probe.out`, `probe2.out`, `probe3.out` im selben Ordner.
Rollen in den Tests: anonym, zwei normale Benutzer (A, B), Community-Owner (M: öffentliche C1 + private P1),
Owner einer anderen Community (N, C2), Moderator einer anderen Community (MOD, C2), Moderator von C1 (MOD1),
Account-gebannter Benutzer (X), eingefrorener Benutzer (F), Shadow-gebannter Benutzer (S), in C1 gebannter Benutzer (CB),
Opfer ohne Zustimmung (V), Admin ohne Gruppenrecht (AD).

---

## Findings

### [AUTHZ-USER-1] Community-Moderatoren erledigen Plattform-Meldungen – auch über ihre eigenen Inhalte – und nehmen sie damit aus der Staff-Warteschlange
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Ort:** `server/routes/communities.ts:573-600`, `server/storage/security-storage.ts:105-144`, `client/src/staff/pages/dashboard.tsx:817,831,862`
- **Code:**
  ```ts
  // communities.ts:584-594
  const member = await storage.getCommunityMember(communityId, userId);
  if (!member || (member.role !== "owner" && member.role !== "moderator")) return fail(res, 403, "Unauthorized");
  const communityReports = await storage.getCommunityReports(communityId);
  if (!communityReports.some(r => r.id === reportId)) return fail(res, 404, "Report not found in this community");
  const updated = await storage.updateReportStatus(reportId, status, userId);   // gleiche Tabelle wie die Staff-Meldungen
  ```
  ```tsx
  // dashboard.tsx:817 / 831 / 862 – Staff-Buttons nur für "pending"
  disabled={updateReportMutation.isPending || r.status !== "pending"}
  ```
- **Angriff:** (Rolle: Community-Owner oder -Moderator, normaler Benutzer)
  1. M (Owner von C1) veröffentlicht in C1 einen regelwidrigen Post. B meldet ihn (`POST /api/reports` → 201, Meldung #2 `pending`).
  2. M ruft `PATCH /api/communities/1/reports/2 {"status":"rejected"}` → **200**, Status `rejected`.
  3. `GET /api/admin/reports?status=pending` (Owner) enthält Meldung #2 nicht mehr; der Post bleibt abrufbar (`GET /api/posts/8` → 200).
  4. Gleiches für einen reinen Moderator (`probe2`): MD meldet-über-eigenen-Post → `PATCH …/reports/3 {"status":"resolved"}` → 200,
     `/api/admin/stats` `pendingReports` 2 → 1, Post bleibt (`GET /api/posts/11` → 200). Im Staff-Dashboard sind die Knöpfe
     „Lösen/Ablehnen“ für die Meldung jetzt deaktiviert.
  5. Umgekehrt setzt der Moderator eine vom Staff bereits abgelehnte Meldung wieder auf `pending` (`PATCH …/reports/3 {"status":"pending"}` → 200).
- **Auswirkung:** Jeder Community-Owner/-Moderator (Community anlegen braucht nur 200 Karma) kann Meldungen über Inhalte seiner Community –
  auch über seine eigenen Posts und Kommentare – unterdrücken, bevor der Plattform-Staff sie sieht; „resolved“ löscht dabei,
  anders als die Staff-Route (`server/routes/reports.ts:114-126`), nichts. Staff-Entscheidungen können zurückgedreht werden.
  Die Plattform-Moderation ist damit für Community-Inhalte umgehbar.
- **Ursache:** Community-Meldungen und Plattform-Meldungen sind derselbe Datensatz (`reports`) mit einem gemeinsamen Status;
  die Community-Route schreibt diesen Status ohne Einschränkung (eigene Inhalte, bereits vom Staff entschiedene Meldungen).
- **Fix:** Community-Entscheidung als eigenes Feld führen (z. B. `community_status`, `community_handled_by`) statt `reports.status`
  zu überschreiben; der Staff-Status bleibt `pending`, bis Staff entscheidet. Mindestens: Moderatoren dürfen Meldungen über Inhalte,
  deren Autor sie selbst (oder ein Owner/Moderator derselben Community) sind, nicht bearbeiten, und Meldungen mit `resolved_by` eines
  Staff-Mitglieds nicht mehr ändern. Betrifft nur `PATCH /api/communities/:id/reports/:reportId`.

### [AUTHZ-USER-2] Medien privater Communities sind ohne Anmeldung abrufbar (`/uploads` ohne Zugriffskontrolle)
- **Schweregrad:** Medium
- **Status:** Bestätigt (öffentlicher Abruf); Verdacht (Vorhersagbarkeit der Dateinamen, nicht nachgestellt)
- **Ort:** `server/index.ts:89-109`, `server/utils/file-upload.ts:141-142` (ebenso 178-179, 212-213)
- **Code:**
  ```ts
  // index.ts – vor Session, Ban-Check und Rate-Limit
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  ...
  express.static(uploadsDir, { index: false, redirect: false, dotfiles: 'ignore', fallthrough: false })
  // file-upload.ts:142
  const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1E9)}`;
  ```
- **Angriff:** (Rolle: anonym; realistisch: ehemaliges/gekicktes/gebanntes Mitglied, jeder, an den eine URL gelangt)
  1. A (Mitglied der privaten Community P1) postet ein Bild in P1 → `mediaUrl = 1797932712963-211503898.png`.
  2. Anonym: `GET /uploads/1797932712963-211503898.png` → **200**, `image/png`, `Cache-Control: public, max-age=31536000, immutable`.
     Der Post selbst ist für Nicht-Mitglieder 404.
  3. Auch der Account-gebannte Benutzer X erhält 200; ein aus P1 gekicktes Mitglied behält über die einmal gesehene URL dauerhaft Zugriff.
- **Auswirkung:** Die Mitgliedschaftsprüfung privater Communities gilt nicht für Bilder/Videos; Medien bleiben nach Kick, Ban oder
  Post-Löschung erreichbar und dürfen von Proxys/CDNs ein Jahr gecacht werden. Die Dateinamen stammen aus Zeitstempel +
  `Math.random()` (kein CSPRNG); aus mehreren eigenen Uploads ließe sich der Generator-Zustand möglicherweise rekonstruieren
  (Verdacht, nicht nachgestellt).
- **Ursache:** Statische Auslieferung des gesamten Upload-Ordners vor jeder Authentisierung; Zugriff wird nur über die Geheimhaltung
  des Dateinamens gesteuert.
- **Fix:** Medien von Posts mit `communityId` einer privaten Community über eine Route ausliefern, die `canViewPost` prüft
  (Lookup `posts.media_url` → Post → `canViewCommunity`), mit `Cache-Control: private, no-store`; öffentliche Medien können statisch bleiben
  (oder getrennte Ordner `uploads/public` / `uploads/private`). Dateinamen mit `crypto.randomBytes(16)` erzeugen (alle drei Multer-Konfigurationen).

### [AUTHZ-USER-3] Admin ohne jedes Gruppenrecht übernimmt beliebige (auch private) Communities
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Ort:** `server/routes/communities.ts:27`, `:366-371` (Moderator hinzufügen), `:426-431` (Einladen), `:479-484` (Rollen ändern)
- **Code:**
  ```ts
  const isGlobalStaff = (user: any) => user?.role === "admin" || user?.role === "owner";
  ...
  if ((!currentMember || currentMember.role !== "owner") && !isGlobalStaff(req.user)) {
      return fail(res, 403, "Only owners can change member roles");
  }
  ```
- **Angriff:** (Rolle: Admin ohne Admin-Gruppe, d. h. ohne jede Berechtigung – `GET /api/admin/stats` → 403 `PERMISSION_DENIED`)
  1. `POST /api/communities/5/moderators {"userId":<eigene ID>}` (private Community P) → 200 (trägt sich selbst ein).
  2. `PATCH /api/communities/5/members/<eigene ID>/role {"role":"owner"}` → 200.
  3. `PATCH /api/communities/5/members/<M>/role {"role":"member"}` → 200 (Gründer degradiert), dann `DELETE /api/communities/5/members/<M>` → 200 (Gründer entfernt).
- **Auswirkung:** Rechteausweitung innerhalb der Staff-Rolle: Überall sonst sind Staff-Aktionen an Gruppenrechte gebunden
  (`hasPermission`), hier genügt die Rolle `admin`. Ein Admin ohne Rechte wird Owner jeder Community, liest danach als Mitglied alle
  Inhalte/Meldungen/Bans, kann Owner entfernen und Mitglieder bannen.
- **Ursache:** Community-Routen prüfen nur die Rolle (`isGlobalStaff`), nicht `userHasPermission(...)`.
- **Fix:** Zentral eine Funktion `canActAsCommunityStaff(user)` = Owner oder Admin mit einem Recht (z. B. `users` oder neues
  `communities`) über `userHasPermission`, und an allen drei Stellen (`:367`, `:426`, `:482`) statt `isGlobalStaff` verwenden.
  Staff-Eingriffe in Communities protokollieren.

### [AUTHZ-USER-4] Benutzer werden ohne Zustimmung als Mitglied oder Moderator eingetragen (auch in private Communities, beliebig oft)
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Ort:** `server/routes/communities.ts:356-412` (`addCommunityMember(..., "moderator")` Zeile 393), `:415-466` (`addCommunityMember(..., "member")` Zeile 449)
- **Code:**
  ```ts
  // invite: Mods UND Owner
  if (!isGlobalAdmin && (!currentMember || (currentMember.role !== "owner" && currentMember.role !== "moderator"))) { ...403 }
  ...
  await storage.addCommunityMember(communityId, targetUserId, "member");
  // moderators: Nicht-Mitglied wird direkt Moderator
  await storage.addCommunityMember(communityId, targetUserId, "moderator");
  ```
- **Angriff:** (Rolle: Community-Owner bzw. -Moderator)
  1. M: `POST /api/communities/2/invite {"userId":V}` (private P1) → 200; V ist sofort Mitglied (`GET /api/user/communities` von V zeigt P1).
  2. M: `POST /api/communities/1/moderators {"userId":V}` → 200; V ist Moderator von C1, ohne je beigetreten zu sein.
  3. V verlässt P1 (`/leave` → 200), M lädt erneut ein → 200 (beliebig wiederholbar).
  4. Auch ein reiner Moderator kann einladen: MOD `POST /api/communities/3/invite {"userId":V}` → 200.
- **Auswirkung:** Fremde Konten werden ungefragt öffentlich (Mitgliederliste, Moderatorenliste, `moderated-communities`) mit beliebigen
  Communities verknüpft – z. B. als „Moderator“ einer anstößigen Community; private Community-Inhalte werden ungefragt in den Feed des
  Opfers gespült; Austreten hilft nicht; jede Einladung erzeugt eine Benachrichtigung (Belästigung). Die Benachrichtigung trägt den Typ
  `community_join_approved` („Anfrage angenommen“), obwohl das Opfer nie angefragt hat.
- **Ursache:** „Einladen“ und „Moderator ernennen“ schreiben die Mitgliedschaft direkt, statt eine Einladung anzulegen, die das Ziel annehmen muss.
- **Fix:** Einladungen als eigener Status (`community_join_requests` mit `status='invited'` oder eigene Tabelle); Mitgliedschaft erst nach
  `POST /api/communities/:id/invites/accept` des Ziels. Moderator-Ernennung nur für bestehende Mitglieder (sonst 404/409) und ebenfalls
  annahmepflichtig oder zumindest ablehnbar; Rate-Limit pro Ziel nach Austritt.

### [AUTHZ-USER-5] Benachrichtigungen tragen Inhalte privater Communities zu Nicht-Mitgliedern (gekickte Autoren, Erwähnte)
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Ort:** `server/routes/comments.ts:40-57`, `server/routes/posts.ts:225,450-458`, `server/services/notification-service.ts:83-108`
- **Code:**
  ```ts
  // comments.ts:40-50 – keine Prüfung, ob der Post-Autor den Post noch sehen darf
  if (post.authorId && post.authorId !== comment.authorId) {
      await notificationService.notify({ userId: post.authorId, ..., preview: comment.content.slice(0, 100), ... });
  }
  // notification-service.ts:91-101 – Erwähnte werden ohne Sichtbarkeitsprüfung benachrichtigt
  if (user && user.id !== actorId && !notifiedUserIds.has(user.id)) {
      await this.notify({ userId: user.id, ..., preview: content.slice(0, 100), ... });
  ```
- **Angriff:** (Rolle: aus einer privaten Community entfernter Benutzer, passiv)
  1. A postet in der privaten Community P, wird dann von M gekickt; `GET /api/posts/9` für A → 404.
  2. M kommentiert A's Post: „SECRET plan for the private group, do not leak“.
  3. A erhält trotzdem die Benachrichtigung `comment_post` mit `preview: "SECRET plan for the private group, do not leak"`
     (DB `notifications` id 18, ausgeliefert über `GET /api/notifications`) sowie `like_post` mit dem Post-Titel.
  4. Ebenso: Ein Mitglied erwähnt `@a2_…` in einem Kommentar in P → A (Nicht-Mitglied) bekommt `mention_comment` mit 100 Zeichen Kommentartext.
- **Auswirkung:** Bis zu 100 Zeichen jedes neuen Kommentars unter den eigenen alten Posts erreichen ehemalige (auch gebannte) Mitglieder
  dauerhaft (laut Code zusätzlich live per WebSocket, `notification-service.ts:68`). Erwähnungen leiten Inhalte an Nicht-Mitglieder weiter, ohne dass der Schreibende das merkt.
- **Ursache:** Benachrichtigungen werden nach Beziehung (Autor/Erwähnung) verschickt, nicht nach der zentralen Sichtbarkeitsregel `canViewPost`.
- **Fix:** In `notificationService.notify` (zentral) bei gesetztem `postId` prüfen, ob der Empfänger den Post sehen darf
  (`canViewCommunity(recipient, post.communityId)` + Shadow-Regel); sonst nicht benachrichtigen bzw. ohne `preview`/`title`. Betrifft
  `comment_post`, `like_post`, `like_comment`, `mention_post`, `mention_comment`.

### [AUTHZ-USER-6] Profilbild-Felder akzeptieren beliebige fremde Upload-Dateien
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/auth.ts:628-636`
- **Code:**
  ```ts
  if (typeof value !== "string" || !/^\/uploads\/[\w.-]+$/.test(value) || value.includes("..")) {
      return res.status(400).json({ error: "Invalid image URL", field });
  }
  ```
- **Angriff:** (Rolle: normaler Benutzer B)
  1. `PATCH /api/profile {"avatarUrl":"/uploads/1797932712963-211503898.png"}` (Bild aus einem Post der privaten Community P1, in der B
     nicht Mitglied ist) → 200; das öffentliche Profil (`GET /api/users/ub_…`, anonym) zeigt es als Avatar.
  2. `PATCH /api/profile {"coverUrl":"/uploads/theme-bg-u2-…png"}` (Theme-Hintergrund von A) → 200.
- **Auswirkung:** Fremde Bilder (Profilbilder anderer Nutzer zum Nachahmen, private Community-Medien, Videos) lassen sich als eigenes
  Profilbild veröffentlichen; zusammen mit AUTHZ-USER-2 wird privates Material auf einer öffentlichen Seite gezeigt. Kein Zugriff über
  die Datei hinaus.
- **Ursache:** Es wird nur das Pfadformat geprüft, nicht, ob die Datei vom Aufrufer über `/api/profile-upload` hochgeladen wurde.
- **Fix:** Beim Profil-Upload den Besitzer im Namen kodieren (wie `theme-bg-u<userId>-…`, `server/routes/themes.ts:21,138`) oder in
  einer Tabelle speichern und in `PATCH /api/profile` nur `profile-u<eigene ID>-….webp` akzeptieren.

### [AUTHZ-USER-7] Lücken im Shadow-Ban: versteckte Inhalte über Neben-Routen, Community-Aktionen voll wirksam
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/routes/users.ts:218-228`; `server/routes/comments.ts:89-95`, `server/routes/reports.ts:37-43`; `server/routes/communities.ts:39-105,134-177,415-466,602-656`
- **Code:**
  ```ts
  // users.ts:222-226 – Titel des Posts ohne Shadow-Prüfung des Post-Autors
  const post = await storage.getPost(comment.postId);
  if (post?.communityId && hidden.has(post.communityId)) return null;
  return { ...comment, post: post ? { id: post.id, title: post.title } : null };
  // comments.ts:91-93 – nur der Post wird geprüft, nicht der Autor des Kommentars
  const post = await storage.getPost(comment.postId);
  const access = await canInteractWithPost(req, post);
  ```
- **Angriff:**
  1. (Benutzer B) S ist shadow-gebannt; sein Post 5 ist für B 404. A kommentiert Post 5. `GET /api/users/<A>/comments` liefert
     `"post":{"id":5,"title":"SHADOW post title text by S"}`.
  2. (Benutzer B, `probe3`) Ein Kommentar von S auf einem öffentlichen Post fehlt in `GET /api/posts/:id/comments`, aber
     `POST /api/comments/8/like` → 200 `{"likes":1}` (S bekommt Karma und eine `like_comment`-Benachrichtigung) und
     `POST /api/reports {"commentId":8}` → 201; nicht existierende IDs → 404 (Existenz-Orakel).
  3. (Shadow-gebannter S) `POST /api/communities` → 201, die Community erscheint für alle in `GET /api/communities`; S lädt B ein
     (B ist danach Mitglied), bannt A aus seiner Community, und seine Beitrittsanfrage an P1 erscheint in `GET /api/communities/2/requests` des Owners.
- **Auswirkung:** Der Shadow-Ban verbirgt nicht alles, was er verbergen soll; Inhalte und Wirkungen eines shadow-gebannten Kontos
  erreichen andere Nutzer. Kein Zugriff auf fremde private Daten.
- **Ursache:** Die Regel aus `server/utils/community-access.ts` (`filterVisibleComments`, `canViewPost`) wird an diesen Stellen nicht
  verwendet; Community-Routen kennen den Shadow-Ban gar nicht.
- **Fix:** `/:username/comments` über `filterVisibleComments` filtern (statt eigener Logik); in `comments.ts` (Like) und `reports.ts`
  (commentId) zusätzlich den Kommentar-Autor gegen `filterShadowHidden` prüfen (404); für shadow-gebannte Akteure Community-Anlage und
  -Moderationsaktionen ablehnen oder nur für sie selbst sichtbar machen, Beitrittsanfragen shadow-gebannter Nutzer in der Anfrageliste
  ausblenden.

### [AUTHZ-USER-8] Name, Beschreibung, Bild und Gründer privater Communities für jeden abrufbar
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/routes/communities.ts:29-37`, `:107-132`
- **Code:**
  ```ts
  router.get("/", async (req, res) => { const communities = await storage.getCommunities(); res.json(communities); });
  router.get("/:slug", async (req, res) => { ... res.json({ ...community, memberInfo, requestStatus }); });
  ```
- **Angriff:** (anonym) `GET /api/communities` listet P1 mit `isPrivate:1`, `name`, `description`, `imageUrl`, `creatorId`;
  `GET /api/communities/privc-…` → 200 mit denselben Feldern.
- **Auswirkung:** Existenz, Thema und Gründer privater Gruppen sind öffentlich (z. B. Selbsthilfe- oder Organisationsgruppen).
  Inhalte, Mitglieder und Posts bleiben geschützt.
- **Ursache:** Keine Sichtbarkeitsregel für Community-Metadaten.
- **Fix:** Bewusste Produktentscheidung treffen; falls privat = unsichtbar: Liste mit `hiddenCommunityIds(req.user)` filtern und
  Detail für Nicht-Mitglieder auf `{id, name, slug, isPrivate, requestStatus}` reduzieren (ohne `description`, `creatorId`) bzw. per Option „versteckt“.

### [AUTHZ-USER-9] Moderatoren heben Bans des Community-Owners auf
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/routes/communities.ts:658-669`
- **Code:**
  ```ts
  const member = await storage.getCommunityMember(communityId, currentUserId);
  if (!member || (member.role !== "owner" && member.role !== "moderator")) return fail(res, 403, "Unauthorized");
  await storage.unbanUserFromCommunity(communityId, targetUserId);
  ```
- **Angriff:** (Rolle: Moderator MOD1 von C1) Owner M bannt CB aus C1; MOD1 ruft `DELETE /api/communities/1/ban/12` → 200; CB kann
  wieder beitreten.
- **Auswirkung:** Die Hierarchie, die für Kick/Ban gilt („Moderatoren nicht gegen Moderatoren“, `:331-334`, `:628-631`), fehlt beim Entbannen;
  ein Moderator kann Entscheidungen des Owners still rückgängig machen (z. B. einen Komplizen zurückholen).
- **Ursache:** `community_bans` speichert nicht, wer gebannt hat; die Route prüft nur „Mod oder Owner“.
- **Fix:** `banned_by` speichern; Entbannen durch Moderatoren nur für eigene Bans bzw. Bans durch Moderatoren, Owner-Bans nur durch Owner.

### [AUTHZ-USER-10] Benutzernamen kollidieren mit festen Pfaden unter `/api/users/…`
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/routes/users.ts:134,145,307,317,328` vor `:340`; `shared/validation.ts:14`; `server/auth.ts:130-133`
- **Code:**
  ```ts
  router.get("/followers", isAuthenticated, ...);   // vor
  router.get("/:username", usersMountOnly, ...);    // dieser Route registriert
  export const usernameField = z.string().trim().min(3).max(30).regex(/^[a-zA-Z0-9_.-]+$/, ...);
  ```
- **Angriff:** (anonym registriert) `POST /api/register` mit `followers`, `search`, `communities` → je 201. Danach liefert
  `GET /api/users/followers` die Follower des **Aufrufers** (anonym 401), `/api/users/search` → `[]`, `/api/users/communities` die
  Communities des Aufrufers; das Profil dieser Konten ist über die Profilseite (`client/src/pages/profile/user-profile.tsx:27`) nicht erreichbar
  (Express-Routing ist zudem case-insensitiv, `FOLLOWERS` trifft dieselbe Route).
- **Auswirkung:** Kaputte bzw. irreführende Profilseiten; ein Konto kann sich so dem Profil-Aufruf (und damit z. B. der Moderation über
  die Profilseite) entziehen. Kein Fremddaten-Leck (es kommen nur Daten des Aufrufers zurück).
- **Ursache:** Benutzernamen teilen sich den Namensraum mit festen Unterpfaden; keine Reservierungsliste.
- **Fix:** Reservierte Namen (`followers`, `following`, `search`, `communities`, `moderated-communities`, `follow`, `profile-upload`,
  `themes`, … case-insensitiv) in `usernameField`/`isReservedUsername` sperren und bestehende Konten umbenennen; oder Profile unter
  eindeutigem Präfix (`/api/users/by-name/:username`) ausliefern.

---

## Geprüft und sauber

Jeweils lokal nachgestellt (Ausgabe `probe*.out`), sofern nicht anders angegeben.

**Allgemein**
- Mass Assignment: `createPostSchema` (`posts.ts:51-60`), `insertCommentSchema`, `insertReportSchema`, `messageSchema`, `insertThemeSchema`,
  `updateProfileSchema`, `preferencesSchema`, `createTicketSchema`, `insertCommunitySchema.omit(...)` verwerfen unbekannte Felder; getestet mit
  `authorId/karma/id/createdAt/mediaUrl/mediaType` (Post → `authorId` = Aufrufer, `karma` 0, `mediaUrl` null), `reporterId/status` (Report → eigener
  Reporter, `pending`), `senderId/read` (Nachricht), `userId/id` (Theme, Präferenzen), `role/isAdmin/karma/verified/isShadowBanned/isFrozen/adminGroupId/emailVerified/id/createdAt`
  (Profil → unverändert `role:user, karma:0`), `createdBy/assignedTo/status` (Ticket → eigener Ersteller, `open`, nicht zugewiesen), `id/creatorId/createdAt` (Community → Aufrufer).
- Eingefrorene Konten: alle Nicht-GET-Anfragen 403 `ACCOUNT_FROZEN` (`ban-check.ts:104-115`), getestet an Post, Kommentar, Folgen, Beitritt, KI.
- Account-gebannte Konten: Session wird nicht mehr deserialisiert → 401 auf allen geschützten Routen (Post, Beitritt, KI); öffentliche Lesezugriffe wie anonym.
- ID-Parameter: `validateIdParams` (`params.ts:17-24`) an allen Routern mit IDs; Body-IDs über `parseId`/zod.

**Posts / Kommentare / Reaktionen / Merken** (`posts.ts`, `comments.ts`, `community-access.ts`)
- `GET /api/posts/:id`, `GET /api/posts/:postId/comments`: privat → 404 für anonym, Nicht-Mitglied, Moderator anderer Community; Shadow-Post → 404 für andere, 200 für Autor (`canViewPost`, `community-access.ts:88-91`).
- `GET /api/posts?communityId=<privat>` → `[]` für Nicht-Mitglieder (`posts.ts:302`).
- `POST /api/posts`: privat/Nicht-Mitglied 404/403, Community-Ban 403, anonym 401 (`posts.ts:121-131`).
- `DELETE /api/posts/:id`, `DELETE /api/comments/:id`: fremd 403, privat 404; Community-Owner/-Moderatoren haben (serverseitig wie im Client, `post-card.tsx:79`, `post-view.tsx:380,463`) kein Löschrecht (`permissions.ts:9-14`).
- `POST /api/posts/:id/save` privat 404; `DELETE /api/posts/:id/save` wirkt nur auf eigene Zeile (`content-storage.ts:665-672`).
- `POST /api/posts/:id/react`, `POST /api/comments/:id/like`, `POST /api/comments`: privat 404, Community-Ban 403 (`canInteractWithPost`, `community-access.ts:97-104`).

**Meldungen (Nutzerseite)** (`reports.ts`)
- `POST /api/reports`: privater Post/Kommentar 404, eigener Inhalt 400, Duplikat 409; `GET/PATCH /api/reports` für Nicht-Staff 404 (`hasPermission`).
- `GET/PATCH /api/communities/:id/reports[/:reportId]` anderer Community → 403; Report aus fremder Community über eigene Community-ID → 404 (`communities.ts:589-592`); Reporter-ID/IP für Nicht-Staff entfernt (`communities.ts:547-553`). (Statuslogik siehe AUTHZ-USER-1.)

**Benutzer / Profile / Folgen** (`users.ts`, `auth.ts`)
- `GET /api/users/:username/saved`: fremd 403, anonym 401 (`users.ts:296`).
- Privates Profil: `posts/comments/liked` anonym 403 `PRIVATE_PROFILE`, angemeldet 200 – entspricht der Definition „nur Mitglieder“ (`users.ts:48`).
- `GET /api/users/:username`: nur öffentliche Felder (`toPublicUser`), E-Mail nur für sich selbst (`users.ts:371`).
- `POST/DELETE /api/{,user/,users/}follow/:userId`: nur eigene Beziehung (Follower = Session-ID), sich selbst 400; `GET followers/following/communities/moderated-communities` liefern nur eigene Daten.
- `GET /api/search` anonym 401; Ergebnis `toPublicUser`.

**Communities** (`communities.ts`)
- Alle Moderationsrouten (`requests`, `approve`, `decline`, Kick, `moderators`, `invite`, Rolle, `bans`, `ban`, Unban, `reports`) als Owner einer anderen Community,
  Moderator einer anderen Community und normaler Benutzer → 403 (33 Aufrufe, alle `getCommunityMember(communityId, …)`-gebunden).
- Moderator gegen Owner/Moderatoren: Selbst-Beförderung 403, Owner kicken/bannen 403, Moderator ernennen 403 (`:332-334`, `:369`, `:482`, `:625-631`).
- Community-Ban: Wiederbeitritt 403, Einladen/Ernennen/Annehmen gebannter Nutzer 409 (`:142`, `:260`, `:380`, `:440`); Ban entfernt die Mitgliedschaft (`community-storage.ts:514`).
- `GET /api/communities/:id/members` privat: Nicht-Mitglied 403, anonym 401 (`:514`).
- Annehmen nur bei offener Anfrage (`community-storage.ts:427-442`); Rolle nur für Mitglieder (`:486-489`), letzter Owner geschützt (`:492-498`), Owner kann nicht austreten (`:207`).

**Nachrichten** (`messages.ts`, `message-storage.ts`)
- `GET /api/messages/:userId` liefert nur die Konversation zwischen Aufrufer und `:userId` (`message-storage.ts:101-104`); B sieht die Nachrichten A↔N nicht (`[]`), auch nicht mit `?before=`.
- `POST /api/messages`: nur bei gegenseitigem Folgen (403 sonst, auch an sich selbst), Absender = Session; Shadow-Absender → zurückgehalten (`messages.ts:38-48`).

**Benachrichtigungen** (`notifications.ts`, `notification-storage.ts`)
- `POST /api/notifications/:id/read`, `DELETE /api/notifications/:id` mit fremder ID → 404 (`user_id`-gebunden, `notification-storage.ts:174-201`); Liste/Counts/Seen/Read-all/Delete-all nur eigene.
- `PATCH /api/notifications/preferences`: nur Flags, `userId`/`id` verworfen; A's Präferenzen unverändert.

**Themes** (`themes.ts`)
- `PATCH/DELETE /api/user/themes/:id` fremd → 404 (Suche in eigener Liste, `themes.ts:60-65,90-95`); `POST` mit fremder `userId`/`id` legt eigenes Theme an.
- `DELETE /api/user/themes/background/:fileRef` fremder Datei → 403 `NOT_FILE_OWNER` (`themes.ts:166-168`).

**Tickets** (`tickets.ts`, `ticket-service.ts`)
- Fremdes Ticket: `GET`, `/history`, `PATCH`, `POST …/comments` → 404 (`getTicketById`, `ticket-service.ts:167`); `?createdBy=<fremd>` wird für Nicht-Staff überschrieben (`ticket-service.ts:95-98`).
- Kommentar eines fremden Tickets über eigenes Ticket bearbeiten/löschen → 404 (`checkCommentAccess`, `ticket-service.ts:311-318`).
- Ersteller darf nur schließen (`priority/assignedTo/resolved` → 403, `tickets.ts:172`); `isInternal` nur Owner (403); `DELETE`, `/restore`, `/stats` für Nicht-Staff 404.
- `relatedUserId`/`relatedPostId` werden gespeichert, aber nur als ID zurückgegeben (keine Daten des verknüpften Objekts).

**KI** (`ai.ts`): anonym 401, eingefroren 403, gebannt 401, normaler Benutzer 200 (Mock); keine IDs/Objekte im Spiel.

**Nur im Frontend vorhandene Prüfungen:** keine gefunden. Abgeglichen: Lösch-Buttons (`post-card.tsx:79`, `post-view.tsx:380,463` = `permissions.ts:9-14`),
Mod-Panel-Rechte (`mod-panel.tsx:423-428` – Server ist gleich oder strenger; Global-Admin-Kick zeigt der Client an, der Server lehnt ihn ab),
Community-Anlage (Karma auch serverseitig, `communities.ts:49`), interne Ticket-Kommentare, Ticket-Statusänderungen, „Default Blue“ (`themes.ts:97`).

---

## Nicht geprüft

- **SQLite-Zweig** (`USE_SQLITE=true`) der Storage-Klassen: nur gelesen, nicht ausgeführt (Testumgebung ist Postgres). Die SQL-Bedingungen der
  geprüften Abfragen entsprechen den Postgres-Zweigen.
- **Vollständige Matrix** „jede Route × jede Rolle“: gebannt/eingefroren wurden an repräsentativen Routen getestet, weil beide Sperren global
  wirken (`deserializeUser` bzw. `banCheckMiddleware` vor allen Routern); Shadow-Ban an allen Lese- und Interaktionspfaden, die ihn berücksichtigen sollen.
- **WebSocket-Zustellung** (`broadcastAboutPost`, Notification-Push): Code gelesen, nicht live mitgeschnitten (Bereich Realtime).
- **Datei-Inhalte der Uploads** (Signatur, Re-Encoding, Größen) und `PATCH /api/profile/password`: andere Prüfbereiche (Upload, Auth).
- **Vorhersagbarkeit von `Math.random()`** für Upload-Namen (AUTHZ-USER-2): nicht praktisch nachgestellt.
- **`GET /api/feed/communities`** (`server/routes/index.ts:253`): nur gelesen (nutzt `filterVisiblePosts` und Mitgliedschaften des Aufrufers).
