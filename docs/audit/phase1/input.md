# Phase 1 – Bereich INPUT: Eingabeverarbeitung und Ausgabe-Kodierung

Stand: Branch `claude/loving-mccarthy-2qremi`, Prüfung am 2026-12-22.
Testserver: Port 5174, Datenbank `ovp1_input` (Kopie von `ovbase`), Produktionsmodus mit `TRUST_PROXY=true`.
Hilfsskripte: `/tmp/claude-0/s/125366839560/scratchpad/phase1/input/` (`t1-uploads.ts`, `t2-multipart-mem.ts`,
`t3-mentions.ts`, `t3b-mentions-pool.ts`, `t4-private-mention.ts`, `t5-settings.ts`, `t6-gifbomb.ts`, `t6b-gif-single.ts`,
`t7-csrf.ts`, `mkgif.mjs`, `redos.ts`). Speicherwerte = `VmRSS` des Server-Prozesses aus `/proc/<pid>/status`.

Geprüft: alle Dateien in `server/routes/*`, `server/auth.ts`, `server/index.ts`, `server/vite.ts`,
`server/utils/{file-upload,params,pagination,http-errors,admin-input,origins}.ts`, `shared/validation.ts`, `shared/schema.ts`,
die Storage-Schicht (`server/storage/*`, nur SQL-Aufbau), `server/services/{settings,notification-service,moderation,openai,ticket-service}.ts`,
`server/middleware/{error-handler,auth,ban-check,request-logger}.ts`, `server/db-maintenance/retention.ts` sowie alle Senken im Client
(`client/src`, Suche nach `dangerouslySetInnerHTML`, `innerHTML`, `href=`, `src=`, `url(`, `style`, `window.location`, `setLocation`, Regex).

---

## Findings

### [INPUT-1] Bildverarbeitung ohne wirksame Arbeitsgrenze: ein Konto legt den Server ~45 s lahm (animierte GIFs)
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Ort:** `server/utils/file-upload.ts:61`, `:94-95`, `:101`; `server/routes/posts.ts:159-180` und `:194`; `server/routes/themes.ts:111`, `:127-135`
- **Code:**
  ```ts
  // file-upload.ts:61
  export const MAX_ANIMATION_PIXELS = 1_500_000_000;
  // file-upload.ts:101
  let img = sharp(filepath, { limitInputPixels: animated ? MAX_ANIMATION_PIXELS : MAX_IMAGE_PIXELS, animated, failOn: "error" });
  // posts.ts:173 – Verarbeitung …
  await sanitizeImage(uploadedFile.path);
  // posts.ts:194 – … erst danach die Wartezeit zwischen Posts
  const created = await storage.getContentStore().createPostWithCooldown(postData, cooldownSeconds);
  ```
- **Angriff:** (angemeldeter Benutzer, ein einziges Konto)
  1. GIF mit 30 identischen Frames à 7000×7000 Pixel bauen (`mkgif.mjs`): 49 MP pro Frame (< 50 MP), 1,47 GP gesamt (< 1,5 GP),
     Dateigröße nur **1,0 MB** (Frames komprimieren auf je 33 KB).
  2. Vier Anfragen gleichzeitig an `POST /api/user/themes/background` (Feld `background`, `image/gif`) oder `POST /api/posts`.
  3. Gemessen (`t6b-gif-single.ts`, ein Konto, 4 parallel):
     - Theme-Hintergrund: alle 200, Dauer 48,6 s, RSS 235 → **2 930 MB**; eine anonyme Anfrage `GET /api/posts` während des Angriffs: **44 560 ms**.
     - Posts: Status `429,429,201,429` nach 49,6 s – die Cooldown-Sperre greift erst **nach** der vollen Verarbeitung –, RSS bis **3 711 MB**, `GET /api/posts` **42 523 ms**.
     - Einzelne Anfrage: 40,6 s Wanduhr, 41,9 s CPU, +680 MB RSS (`t6-gifbomb.ts`, `PAR=1`).
- **Auswirkung:** Jeder angemeldete Benutzer kann mit 4 MB Upload den Dienst für alle (auch anonyme Besucher) für ~45 s praktisch
  stilllegen und den Speicher um ~3 GB treiben; in Schleife wiederholt ist der Dienst dauerhaft gestört, in einem Container mit
  Speicherlimit droht der OOM-Abbruch (nicht ausgelöst, siehe „Nicht geprüft“). Der Theme-Endpunkt hat gar keine Mengenbegrenzung
  (nur `apiLimiter` 1000/15 min); `POST /api/posts` blockt Wiederholungen erst nach getaner Arbeit. Die Hänger betreffen alles, was den
  libuv-Threadpool braucht (gzip über `compression`, Dateizugriffe, bcrypt beim Login): die vier sharp-Jobs belegen alle 4 Threads
  (Erklärung aus dem Messbild: bei 1 paralleler Anfrage blieb die Latenz normal, bei 4 nicht).
- **Ursache:** Die Grenze von 1,5 Gigapixel pro Animation begrenzt die Arbeit nicht praktikabel (Dekodieren + GIF-Neukodierung von
  1,5 GP dauert ~40 s CPU); es gibt weder ein Limit für gleichzeitige Bildjobs noch ein sharp-Timeout, und die Cooldown-Prüfung steht
  hinter der teuren Verarbeitung.
- **Fix:** Zentral in `sanitizeImage`: Gesamtbudget für Animationen drastisch senken (z. B. ≤ 100 MP gesamt und ≤ 200 Frames, Frames
  ≤ 4096×4096), `sharp(...).timeout({ seconds: 10 })` setzen und alle sharp-Aufrufe (`sanitizeImage`, `processProfileImage`) über eine
  globale Warteschlange mit 1–2 parallelen Jobs laufen lassen (z. B. `p-limit`; ggf. Worker-Prozess). In `POST /api/posts` die
  Cooldown-Bedingung **vor** der Verarbeitung prüfen (atomare Prüfung beim Insert bleibt), Upload-Routen (`/api/user/themes/background`,
  `/api/profile-upload`, `/api/posts`) mit einem eigenen Limiter pro Konto versehen.

### [INPUT-2] Multipart-Routen ohne Feldlimits: ein Request belegt beliebig viel Speicher
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Ort:** `server/utils/file-upload.ts:204` (Theme-Hintergrund), `:238` (Profilbild); genutzt in `server/routes/themes.ts:111` und `server/routes/users.ts:390`
- **Code:**
  ```ts
  limits: { fileSize: 5 * 1024 * 1024 } // themeBackgroundUpload
  limits: { fileSize: PROFILE_IMAGE_MAX_BYTES, files: 1 } // profileUpload
  // zum Vergleich postUpload (file-upload.ts:171): { fileSize, files: 1, fields: 20, fieldSize: 256 * 1024 }
  ```
- **Angriff:** (angemeldeter Benutzer mit CSRF-Token) Multipart-Body mit N Textfeldern à knapp 1 MB (busboy-Standard `fieldSize`)
  per `Transfer-Encoding: chunked` senden (`t2-multipart-mem.ts`). multer liest alle Felder nach `req.body` (`fields` ist standardmäßig
  unbegrenzt); erst danach antwortet die Route 400.
  - `POST /api/user/themes/background`, 300 Felder: RSS 128 → **482 MB** (bleibt nach der Anfrage belegt).
  - `POST /api/profile-upload`, 600 Felder (frischer Server): RSS 203 → **868 MB**.
  - Gegenprobe `POST /api/posts` (Limits gesetzt): 300 Felder → 400, kein Anstieg.
  - 4 × 500 Felder parallel an den Theme-Endpunkt: RSS **1 722 MB**.
- **Auswirkung:** Speichererschöpfung des Node-Prozesses durch einen angemeldeten Benutzer; der Speicherbedarf wächst linear mit Größe
  und Anzahl paralleler Anfragen bis zum Heap-/Containerlimit (Absturz aller Sitzungen). Hinter dem in `DEPLOYMENT.md:277` gezeigten
  nginx mit `client_max_body_size 10M` ist der einzelne Request auf 10 MB begrenzt; ohne Proxy (Compose veröffentlicht Port 5000 direkt)
  gilt keine Grenze.
- **Ursache:** Die Limits werden pro multer-Instanz einzeln gepflegt; zwei der drei Instanzen setzen weder `fields`, `fieldSize` noch `parts`.
  Die globale 1-MB-Grenze von `express.json` gilt für Multipart nicht.
- **Fix:** Eine zentrale Fabrik für multer-Instanzen mit sicheren Standardwerten (`fields` ≤ 5, `fieldSize` ≤ 1 KB, `parts` ≤ 6,
  `files: 1`, `headerPairs`) und für alle drei Instanzen verwenden; zusätzlich ein Gesamtlimit pro Request in der App (z. B.
  `Content-Length`/gezählte Bytes ablehnen), nicht nur im optionalen Proxy.

### [INPUT-3] Admin-Einstellungen ohne Wertprüfung: Admin mit Recht `settings` sperrt den Owner dauerhaft aus dem Admin-Bereich aus
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Ort:** `server/routes/admin.ts:529-544`, `server/services/settings.ts:61-85`, `server/routes/index.ts:238-251`
- **Code:**
  ```ts
  // admin.ts:532-538
  const { value } = req.body;
  ...
  await SettingsService.set(req, existing.category, existing.key, value);
  // settings.ts:75
  const plainValue = typeof value === "string" ? value : JSON.stringify(value);
  // routes/index.ts:244 – gilt für jeden, auch für Owner
  if (allowed.some((a) => a.replace(/^::ffff:/, "") === ip)) return next();
  ```
- **Angriff:** (Admin mit Gruppenrecht `settings`; im Test mit dem Owner selbst nachgestellt, `t5-settings.ts`)
  1. `PATCH /api/admin/settings/16` (`security.admin_ip_allowlist`) mit `{"value":"203.0.113.250"}` → 200.
  2. Danach antwortet jeder `/api/admin/*`-Aufruf des Owners mit **403** `{"error":"Forbidden"}`; auch der Versuch, die Einstellung
     zurückzusetzen (`PATCH /api/admin/settings/16`), liefert 403. Ein Admin, der seine eigene IP einträgt, behält als Einziger Zugriff;
     der Owner kann ihn über die App weder entfernen noch herabstufen (alle Benutzer- und Gruppenrouten liegen unter `/api/admin`).
  3. Weitere ungeprüft gespeicherte Werte (alle 200): `site_name` mit 900 000 Zeichen (wird danach an jeden anonymen Besucher über
     `GET /api/public/settings` ausgeliefert: 900 127 Bytes pro Seitenaufruf), `maintenance_mode` = `{"evil":true}`,
     `post_cooldown_seconds` = `-100`, `session_timeout_minutes` = `"abc"`, `support_email` = `["a",{"b":1}]`, `max_upload_size_mb` = `1e308`.
- **Auswirkung:** Ein nachrangiger Admin kann den Owner aus der gesamten Admin-API aussperren; Wiederherstellung nur per direktem
  Datenbankzugriff (zusätzlich bis zu 5 min Settings-Cache). Daneben Bandbreitenverstärkung zu Lasten aller Besucher und unsinnige
  Konfigurationszustände, die von den Lesestellen nur zufällig abgefangen werden (z. B. `parseInt`, `=== "true"`).
- **Ursache:** Der Endpunkt übernimmt `value` beliebigen Typs und Umfangs; `valueType` der Zeile wird beim Schreiben nicht beachtet;
  die IP-Allowlist hat weder Formatprüfung noch Schutz gegen Selbst-/Owner-Aussperrung.
- **Fix:** Pro Einstellung ein Schema (aus `valueType` plus schlüsselspezifischen Regeln: Boolean nur `true/false`, Integer mit
  Wertebereich, Texte mit Längengrenze, `admin_ip_allowlist` nur gültige IP/CIDR-Liste) und alles andere mit 400 ablehnen; die Allowlist
  nur speichern, wenn die aufrufende IP enthalten ist, und Owner (oder einen per Umgebungsvariable gesetzten Notfallzugang) davon
  ausnehmen; Änderungen an `security.*` nur dem Owner erlauben.

### [INPUT-4] @-Erwähnungen schicken Inhalte privater Communities an Nichtmitglieder
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Ort:** `server/services/notification-service.ts:83-107` (Vorschau Zeile 99); Aufrufe `server/routes/comments.ts:54`, `server/routes/posts.ts:225`
- **Code:**
  ```ts
  const user = await storage.getUserByUsername(username);
  if (user && user.id !== actorId && !notifiedUserIds.has(user.id)) {
    await this.notify({ userId: user.id, ..., preview: content.slice(0, 100), actionUrl: ... });
  ```
- **Angriff:** (`t4-private-mention.ts`) Mitglied einer privaten Community kommentiert dort `@<Nichtmitglied> CONFIDENTIAL: merger …`.
  Das Nichtmitglied bekommt `GET /api/posts/6` → 404, aber in `GET /api/notifications` die Vorschau
  `"@privOut_… CONFIDENTIAL: merger with ACME on 2027-01-15"` samt `actionUrl` `/post/6#comment-29` (auch live per WebSocket).
- **Auswirkung:** Bis zu 100 Zeichen privater Community-Inhalte (Posts und Kommentare) erreichen Personen außerhalb der Community, sobald
  ein Mitglied sie erwähnt – auch versehentlich. Der Fehler liegt im Grenzbereich zu AUTHZ und ist hier gemeldet, weil er aus der
  Eingabeverarbeitung der Erwähnungen folgt.
- **Ursache:** `notifyMentions` löst Namen auf und benachrichtigt ohne Prüfung, ob der Erwähnte den Beitrag sehen darf.
- **Fix:** In `notifyMentions` für jeden Erwähnten `canViewPost`/Community-Mitgliedschaft prüfen und sonst nicht benachrichtigen;
  dieselbe Prüfung in `notificationService.notify` für alle inhaltsbezogenen Typen (`postId` gesetzt) zentral erzwingen.

### [INPUT-5] Unbegrenzte Anzahl Erwähnungen: tausende DB-Abfragen und Massenbenachrichtigung pro Kommentar
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/services/notification-service.ts:83-107`
- **Code:**
  ```ts
  const matches = content.matchAll(mentionRegex);
  for (const match of matches) {
    const user = await storage.getUserByUsername(username); // eine Abfrage pro Treffer, nacheinander
  ```
- **Angriff:** (angemeldeter Benutzer, `t3-mentions.ts`, `t3b-mentions-pool.ts`)
  - Kommentar (10 000 Zeichen) mit 2 260 Erwähnungen nicht existierender Namen: **1 818 ms** statt 12 ms; 20 solche Kommentare parallel:
    7,8 s, anonyme `GET /api/posts`-Latenz steigt von 16 ms auf 30–52 ms.
  - Ein Kommentar mit 25 echten Benutzernamen: alle 25 erhalten eine Benachrichtigung (bei ~12 Zeichen pro Name sind ~800 Empfänger
    pro Kommentar möglich; Namen liefert `GET /api/search`).
- **Auswirkung:** Abfrage-Verstärkung (~190 Abfragen pro KB Text) und Benachrichtigungs-Spam an viele Nutzer mit einer Aktion; Posts
  (20 000 Zeichen + Titel) verdoppeln den Effekt.
- **Ursache:** Keine Obergrenze und keine Deduplizierung der Namen vor der Datenbankabfrage; Abfragen einzeln statt gesammelt.
- **Fix:** Namen deduplizieren, auf z. B. 10 Erwähnungen pro Beitrag begrenzen (Rest ignorieren), eine Abfrage
  `WHERE lower(username) IN (...)` statt Schleife; optional Limiter für Erwähnungs-Benachrichtigungen pro Absender.

### [INPUT-6] Videos werden nur an 4–8 Bytes erkannt und unverändert gespeichert/ausgeliefert
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/utils/file-upload.ts:25-30`, `:76-79`, `:161-169`; `server/routes/posts.ts:159`, `:165`, `:182-184`
- **Code:**
  ```ts
  const ftypMatch = hex.slice(8, 16) === "66747970";
  if (mimetype === 'video/mp4' && ftypMatch) return true;      // file-upload.ts:27-29
  if (!['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext)) return; // sanitizeImage: Videos unbearbeitet
  const isImage = uploadedFile.mimetype.startsWith("image/");   // posts.ts:159 – Typ vom Client
  ```
- **Angriff:** (angemeldeter Benutzer, `t1-uploads.ts`) Datei = `00 00 00 18 'ftypisom'` + 12 Nullbytes + HTML/Skript/beliebige Bytes,
  Client-MIME `video/mp4`, Dateiname `evil.html` → `201`, `mediaType: "video"`. `GET /uploads/<name>.mp4` liefert die **byte-identische**
  Datei (inkl. `<script>`) mit `video/mp4`, `nosniff` und `sandbox`-CSP. Ebenso `video/webm` mit nur `1a45dfa3` + Text → 201.
- **Auswirkung:** Kein XSS (Typ, `nosniff` und CSP-`sandbox` verhindern die Ausführung – geprüft), aber: beliebige Dateien lassen sich
  unter der Domain der Plattform ablegen (Malware-/Phishing-Hosting mit `.mp4`-Endung, öffentlich und 1 Jahr cachebar), und echte Videos
  behalten alle Metadaten (z. B. GPS-Koordinaten, Gerätedaten in MP4-Atomen) – Datenschutzleck für Hochladende.
- **Ursache:** Videos werden weder geparst noch neu verpackt; Bild/Video-Entscheidung folgt dem vom Client gesendeten MIME-Typ.
- **Fix:** Videos serverseitig prüfen und neu verpacken (z. B. `ffprobe` zur Validierung, `ffmpeg -map_metadata -1 -c copy` zum
  Remuxen/Metadaten-Entfernen) oder Video-Upload deaktivieren; Typ aus dem erkannten Inhalt bestimmen (z. B. `file-type` auf den
  vollständigen Container), nicht aus `file.mimetype`.

### [INPUT-7] Profilbild-URLs akzeptieren jede Datei unter `/uploads/` (fremde Dateien, Videos, nicht existierende Dateien); Admin-Felder Freitext
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/auth.ts:628-637`; `shared/schema.ts:642-644`
- **Code:**
  ```ts
  if (typeof value !== "string" || !/^\/uploads\/[\w.-]+$/.test(value) || value.includes("..")) { ... 400 }
  avatarUrl: reqOptionalText(2048), profilePictureUrl: reqOptionalText(2048), coverUrl: reqOptionalText(2048), // Admin
  ```
- **Angriff:** (`t1-uploads.ts`) Benutzer B setzt `avatarUrl` auf das Video von Benutzer A (`/uploads/<A>.mp4`) → 200; `coverUrl`
  `/uploads/does-not-exist-yet.png` → 200. Admins mit Recht `users` dürfen beliebigen Text (z. B. `/api/...`-Pfade) als Bild-URL setzen,
  der bei jedem Betrachter als `<img src>` mit dessen Cookies (same-origin GET) geladen wird.
- **Auswirkung:** Übernahme fremder hochgeladener Bilder als eigenes Profilbild (Identitätsvortäuschung ohne Neu-Upload, Bilder aus
  privaten Communities bei bekanntem Namen), kaputte/gesteuerte Bild-Requests; kein Skriptausführungspfad (React, `img src`, CSP `img-src 'self' data: blob:`).
- **Ursache:** Es wird nur das Pfadmuster geprüft, nicht Herkunft, Eigentümer oder Typ der Datei.
- **Fix:** Nur Dateien zulassen, die `POST /api/profile-upload` für **diesen** Benutzer erzeugt hat (Benutzer-ID im Dateinamen wie bei
  `theme-bg-u<id>-…` oder Upload-Tabelle), Muster auf `^/uploads/profile-u<id>-\d+-\d+\.webp$` einschränken und Existenz prüfen; dieselbe
  Regel für `PATCH /api/admin/users/:id`.

---

## Geprüft und sauber

**SQL-Injection**
- Postgres-Pfad: alle `sql\`…\``-Fragmente interpolieren nur Werte (gebundene Parameter) oder Spaltenobjekte; `sql.raw` nur in Migrationen mit Konstanten (`server/migrations/ensure_postgres_columns.ts:106`, `server/migrations/user_case_uniqueness.ts:27,37`).
- SQLite-Pfad: dynamische Spaltennamen nur aus zod-gefilterten bzw. festen Schlüsseln (`server/storage/user-storage.ts:193-215`, `support-storage.ts:139-148`, `notification-storage.ts:321-340` mit `PREFERENCE_FLAGS`, `security-storage.ts:225-236` nach `insertAdminGroupSchema`, `theme-storage.ts:67-83`); `IN (...)` nur aus `?`-Platzhaltern; `ORDER BY` aus fester Auswahl (`support-storage.ts:81-84`).
- ORDER BY aus Eingaben: `sortBy` per Whitelist (`server/routes/tickets.ts:99`, `server/routes/mod-performance.ts:14-16`, `server/services/moderator-performance-service.ts:262`).
- LIKE: Benutzersuche und Admin-Benutzerliste escapen `\ % _` mit `ESCAPE '\\'` (`server/storage/user-storage.ts:19,556-574`, `server/routes/admin.ts:96-97`); Ticket-Suche (`support-storage.ts:74,97`) escaped Platzhalter nicht – nur Funktionsfehler (Treffer zu breit, Nicht-Staff nur eigene Tickets), keine Injektion; unter SQLite fehlt bei `like()` in `admin.ts:445-450`/`monitoring.ts:40-45` die `ESCAPE`-Klausel (ebenfalls nur Funktion).

**XSS / Ausgabe-Kodierung**
- Keine HTML-Senken im Client: einzige `dangerouslySetInnerHTML`-Stelle `client/src/components/ui/chart.tsx:73` erhält nur Konstanten (`client/src/staff/components/analytics/TrendChart.tsx:17-22`); kein Markdown/Linkify; React escaped alle Texte; i18n `escapeValue:false` ist in React unkritisch (`client/src/lib/i18n.ts:24`), `<Trans>` nur mit konstantem Text (`theme-builder.tsx:1639`).
- Links aus Daten: Website und Ticket-URL nur über `safeExternalUrl` (http/https, Hostprüfung, `rel="noopener noreferrer"`) – `client/src/lib/safe-url.ts:9-29`, `ProfileHeader.tsx:134-149`, `TicketDetailPage.tsx:321`; Server: `websiteField` (`shared/validation.ts:67-80`), `httpUrl` (`server/utils/admin-input.ts:33-47`).
- `src`/`style` aus Daten: nur `<img src>`/`<video src>` (keine Skriptausführung, CSP `img-src 'self' data: blob:`); Theme-Werte über `isSafeGradient`/`isSafeColorValue`/`safeBackgroundImageUrl`/`safeFontName` (`client/src/lib/theme-utils.ts:171-230,269,662-680`), Themes sind nur für den Eigentümer sichtbar.
- Server-HTML: kein `res.send` mit dynamischem Inhalt (Suche ohne Treffer außer der statischen DB-Fehlerseite `server/routes/index.ts:81`); Verifikations-Mail escaped den Benutzernamen (`server/utils/email.ts:12-18`).
- CSP `script-src 'self'` in Produktion (`server/index.ts:56`), Uploads mit `sandbox`-CSP und `nosniff` (`server/index.ts:97-98`, im Test bestätigt).

**CSRF**
- `validateCsrf` für alle `/api`-Methoden außer GET/HEAD/OPTIONS vor allen Routern und vor multer (`server/routes/index.ts:227`, `server/auth.ts:52-69`); getestet (`t7-csrf.ts`): ohne/leeres Token → 403 für JSON, Multipart (`/api/posts`, `/api/profile-upload`), `text/plain`, `/api/logout`, DELETE.
- Der `!==`-Vergleich (`server/auth.ts:58`) ist nicht zeitkonstant, aber nicht ausnutzbar: eine fremde Seite kann den Header `X-CSRF-Token` ohne erfolgreichen CORS-Preflight gar nicht setzen und das Token nicht lesen (`/api/csrf-token` ohne `Access-Control-Allow-Origin` für fremde Origins, getestet).
- Cookie `HttpOnly; SameSite=Lax` (getestet); kein `urlencoded`-Parser (`server/index.ts:75-77`); kein Method-Override (getestet).
- WebSocket: fremde Origin und `null` → 403 (getestet); ohne Origin akzeptiert (bewusst so gelassen, ATK-RT-4); Server liest keine Client-Frames (`server/routes/index.ts:379-402`).

**SSRF / Open Redirect**
- Keine serverseitigen Requests mit Benutzer-URL: einzige externe Ziele Groq (fester Host, `imageContext` wird nicht gesendet, `server/services/openai.ts:46-65`) und SendGrid; Community-`imageUrl` wird nur vom Browser geladen und dort von der CSP blockiert.
- Kein `res.redirect` im Server; Client-Navigation aus Daten nur mit serverseitig erzeugten `actionUrl`s (`notification-item.tsx:41-42`) bzw. fest präfixierten Pfaden (`post-view.tsx:76-81`).

**Path Traversal**
- `/uploads`: `express.static` lehnt `..` ab – `/uploads/../../../../etc/passwd`, `..%2f`, `%2e%2e` → 403, `....//` → 404 (getestet). Lead 4 (`fs.existsSync(path.join(uploadsDir, req.path))`, `server/index.ts:92-94`) prüft zwar Pfade außerhalb des Upload-Ordners, das Ergebnis geht aber nur in ein Debug-Log; keine beobachtbare Wirkung, nur unnötiger synchroner Syscall (Härtung: Zeile entfernen).
- Alle `fs`-Aufrufe mit Pfaden aus multer (serverseitig generierte Namen) oder Konstanten; Theme-Hintergrund-Löschen mit `OWNED_BG`, Eigentümer- und `dirname`-Prüfung (`server/routes/themes.ts:162-172`); Upload-Dateiname `../../x.svg` ignoriert (getestet).

**Prototype Pollution**
- Keine Merges von Request-Objekten (Suche nach `...req.body`, `Object.assign(…req…)`, `merge` ohne Treffer); `qs` verwirft `__proto__` (`/api/tickets?__proto__[status]=x` → 400), JSON-`__proto__` wird von zod entfernt (`PATCH /api/profile` mit `__proto__.role` → Rolle unverändert `user`), multer-Body ist `Object.create(null)` (`node_modules/multer/lib/make-middleware.js:136`), Multipart-`__proto__[isAdmin]` ohne Wirkung (getestet).

**ReDoS**
- Alle Server-Regexe auf Eingaben sind linear; Messung mit 1-MB-Eingaben (`redos.ts`): zod-E-Mail ≤ 17 ms, Website 0,6 ms, Community-URL 8 ms, Theme-JSON 53 ms, Moderationsfilter 64 ms, Erwähnungs-Regex 1 ms. Client: keine Regex auf fremde Inhalte außer `content.replace(actorName, "")` (String, kein Regex, `notification-item.tsx:131`); `isSafeGradient` auf ≤ 1000 Zeichen.

**Validierung von Body, Query und Params**
- Pfad-IDs in allen Routern über `validateIdParams` (`^[1-9]\d{0,9}$`, ≤ 2^31-1); `:username`/`:slug` mit Länge/Steuerzeichen-Prüfung (`server/routes/users.ts:29-35`, `communities.ts:16-21`); `:testName` per Liste (`security.ts:105`), `:fileRef` per Regex.
- Bodies über zod-Schemas mit Längen, Enums und NUL-Prüfung (`shared/validation.ts`, `shared/schema.ts:604-669`, `server/routes/tickets.ts:22-48`, `admin.ts:567-584,656-673,761-765`, `notifications.ts:351-357`, `ai.ts:9-14`); Query-Werte über `queryString`/`queryInt`/`parsePagination`/`nonStringQuery` (Arrays/Objekte → 400 oder ignoriert).
- Login-Typverwirrung: Objekt/Array als Benutzername/Passwort → 401 „Missing credentials“, 1-MB-Passwort → 401 (getestet); `verifyPassword` lehnt Nicht-Strings ab (`server/utils/password-hash.ts:24`).
- Einzige ungeprüfte Body-Eingabe: `PATCH /api/admin/settings/:id` → INPUT-3.

**Uploads**
- Bilder: Signatur zum angegebenen MIME-Typ, danach Neukodierung im eigenen Format mit Pixelgrenze pro Frame (`server/utils/file-upload.ts:8-118`); Profilbilder auf WebP 512/1800 px verkleinert, 50 MP-Grenze (`:252-270`). SVG als `image/png` → 400 `INVALID_SIGNATURE`, als `image/svg+xml` → 400 `NO_FILE` (getestet).
- Dateinamen und Endungen serverseitig aus dem MIME-Typ (`:141-158`, `:176-193`, `:210-227`); Auslieferung mit Endungs-Content-Type, `nosniff`, `sandbox`-CSP (getestet). Ausnahmen: Arbeitsgrenze → INPUT-1, Feldlimits → INPUT-2, Videos → INPUT-6, Profil-URLs → INPUT-7.

---

## Nicht geprüft

- **Absturz durch Speicherüberlauf** (INPUT-1/INPUT-2) nicht bis zum Ende ausgelöst: V8-Heap-Limit des Testprozesses 8 GB auf einer gemeinsam genutzten Maschine; gemessen wurde nur das lineare Wachstum (bis 3,7 GB).
- **Animierte WebP-Bomben** auf dem Theme-Endpunkt nicht separat gemessen (gleicher Codepfad `sanitizeImage` wie GIF).
- **SQLite-Modus** nur per Code-Review geprüft, kein Testserver mit `USE_SQLITE=true` gestartet.
- **XSS im echten Browser** nicht erneut ausgeführt (`tests/attacks/xss.browser.attack.mjs` existiert); Bewertung beruht auf der vollständigen Senken-Suche im Client.
- **Vite-Entwicklungsmodus** (`server/vite.ts:44-97`, `NODE_ENV=development`) nicht gestartet; Produktionspfad `serveStatic` geprüft.
- **Reverse-Proxy-Konfiguration** (nginx-Limits) liegt nicht im Repository; nur das Beispiel in `DEPLOYMENT.md:273-290` berücksichtigt.
- Lead 19 (kein Profanity-Filter für Kommentare/Nachrichten) ist kein Sicherheitsproblem und wurde daher nicht als Finding aufgenommen.
