# Phase 1 – LOGIC-INFRA (Geschäftslogik und Infrastruktur)

Stand: 2026-12-22, Branch `claude/loving-mccarthy-2qremi`. Testserver: Port 5176, DB `ovp1_logic`
(`run-dev.sh`: Produktionsmodus, `TRUST_PROXY=true`, **ohne** `AUTO_PUNISHMENT_DRY_RUN`, also mit dem Code-Standard).
Hilfsskripte: `/tmp/claude-0/s/125366839560/scratchpad/phase1/logic-infra/` (`bf-freeze.mts`, `victim-check.mts`,
`lockout.mts`, `race.mts`, `karma.mts`, `xff.mts`, `ws-ban.mts`, `mention.mts`, `echo/echo.cjs`).
Secrets werden nirgends im Klartext genannt (nur Ort und Art).

Übersicht:

| ID | Schweregrad | Status | Titel |
|---|---|---|---|
| LOGIC-INFRA-1 | Medium | Bestätigt | Anonyme frieren mit 10 falschen Logins jedes ältere Konto ein, auch Owner (Auto-Punishment gegen das Opfer, Race in der Anomalie-Erkennung) |
| LOGIC-INFRA-2 | Medium | Bestätigt (Mechanismus) / Verdacht (IPv6-Pfad) | `TRUST_PROXY=true` + Port 5000 auf allen Interfaces: Verbindungen über docker-proxy/privatem Netz wählen `req.ip` selbst (IP-Bans, Admin-Allowlist, alle Limits) |
| LOGIC-INFRA-3 | Medium | Bestätigt | Login-Sperre pro Konto: jeder sperrt jedes Konto beliebig lange aus |
| LOGIC-INFRA-4 | Medium | Verdacht | `ws` 8.22.0 (GHSA-37g9-w4hg-h9qr, Pong-Speicher-DoS) erreichbar für jeden eingeloggten Nutzer |
| LOGIC-INFRA-5 | Medium | Verdacht | Stress-Tests im Produktionsprozess: Admin mit `stress_test` bringt den Dienst zum Absturz (nicht abbrechbar, keine Admin-Allowlist) |
| LOGIC-INFRA-6 | Medium | Verdacht | Multipart ohne Feldanzahl-Limit (`/api/profile-upload`, `/api/user/themes/background`): Speicher-DoS durch Nutzer |
| LOGIC-INFRA-7 | Low | Bestätigt | Karma-Farming über Selbst-Likes, Löschen nimmt Karma nicht zurück: Karma-Schwelle für Communities in 5 s umgangen |
| LOGIC-INFRA-8 | Low | Bestätigt | Race Conditions ohne Unique-Index/Sperre: Follows, Beitrittsanfragen, Ticket-Status, Bans |
| LOGIC-INFRA-9 | Low | Bestätigt | Erwähnungen: Inhalt privater Communities landet in Benachrichtigungen von Nicht-Mitgliedern; unbegrenzte Fan-out-Erwähnungen |
| LOGIC-INFRA-10 | Low | Bestätigt | IP-Ban und Freeze gelten nicht für WebSocket |
| LOGIC-INFRA-11 | Low | Bestätigt | Ohne `NODE_ENV` (empfohlener PM2-Start) Stacktraces mit absoluten Pfaden |
| LOGIC-INFRA-12 | Low | Verdacht | Auto-Punishment halb verdrahtet: `ip_ban`/`hardware_ban` tun nichts, werden aber als Erfolg gebucht; API-Abuse-Erkennung nie aufgerufen |
| LOGIC-INFRA-13 | Low | Bestätigt | Kein HSTS in App und Beispiel-Proxy-Konfiguration |
| LOGIC-INFRA-14 | Low | Verdacht | Docker-Härtung: Node 20 (EOL), Compiler im Laufzeit-Image, beschreibbarer App-Code, Compose ohne Härtungsoptionen |
| LOGIC-INFRA-15 | Low | Verdacht | Ban-Check „fail-open“ und DB-Abfrage für jede statische Datei ohne Rate-Limit |
| LOGIC-INFRA-16 | Low | Bestätigt | Keine Inhalts-Limits für Kommentare/Nachrichten/Tickets/Follows (nur 1000 Requests/15 min/IP) |
| LOGIC-INFRA-17 | Low | Verdacht | Hilfsskripte: Secret-Präfixe in `debug-env.ts`, fester Dev-`SESSION_SECRET`, feste Testpasswörter |
| LOGIC-INFRA-18 | Low | Verdacht | Vite-Dev-Server (GHSA-p4f5-76q4-ffq7, `server.fs.deny`-Bypass) im Entwicklungsmodus auf `0.0.0.0` mit `allowedHosts: true` |
| LOGIC-INFRA-19 | Low | Bestätigt | Eingecheckte Upload-Datei trotz `.gitignore` |

---

## Findings

### [LOGIC-INFRA-1] Anonyme frieren mit 10 falschen Logins jedes ältere Konto ein, auch Owner
- **Schweregrad:** Medium (anonym, gezielt gegen beliebige Konten inkl. Owner/Admins; wiederholbar alle 2 h)
- **Status:** Bestätigt
- **Ort:** `server/services/anomaly-detector.ts:17-58, 295-338`, `server/services/auto-punishment-engine.ts:21, 76-88, 91-105, 108-111, 160-164`, `server/services/auto-punishment-defaults.ts:10-23`, `server/services/activity-logger.ts:120-122`, `server/auth.ts:238-253`
- **Code:**
  ```ts
  // auth.ts:244 – falsches Passwort wird dem OPFER zugeordnet
  activityLogger.log({ userId: user.id, action: 'auth.login_failed', ... status: 'failure', req });
  // anomaly-detector.ts:296-310 – Dedup per SELECT, dann INSERT; keine Sperre, kein Unique-Index
  const [existing] = await tx.select()...where(... eq(anomalyEvents.status, 'open'), gte(createdAt, now-5min))
  if (existing) { ...; return; }
  const [inserted] = await tx.insert(anomalyEvents).values({...})
  // activity-logger.ts:120 – Erkennung für jeden Eintrag des Batches parallel
  for (const entry of recordsToInsert) { this.runAnomalyDetection(entry).catch(...) }
  // auto-punishment-engine.ts:21 – Standard: strafend, solange die Variable nicht exakt "true" ist
  private readonly DRY_RUN = process.env.AUTO_PUNISHMENT_DRY_RUN === 'true';
  ```
- **Angriff (anonym, eine IP):** 10× `POST /api/login` mit dem Benutzernamen des Opfers und falschem Passwort.
  Die 10 Einträge werden in einem Batch geschrieben, die Anomalie-Prüfung läuft für alle 10 gleichzeitig, mehrere
  passieren die Dedup-Prüfung. Nachgestellt (`bf-freeze.mts`, Opfer = Konto mit Rolle `owner`, `created_at` 3 Tage alt):
  ```
  failed logins 401 x10
  anomaly_events: 3 × brute_force_login/critical, alle innerhalb 2 ms (09:43:42.549/.549/.551)
  auto_punishment_executions: 3 × "Brute Force → Account einfrieren" freeze success=1 (auch die Cooldown-Prüfung ist ein Race)
  users: is_frozen=1, frozen_until=+1h
  victim login (correct password) 200
  victim POST /api/posts 403 ACCOUNT_FROZEN
  victim (owner) PATCH /api/admin/settings/1 403 ACCOUNT_FROZEN
  ```
  Die Regel verlangt eigentlich 3 Vorfälle in 24 h (`escalateAfterCount: 3`) und 5 min Abstand (Dedup); durch das Race
  reichen 10 Requests in einer Sekunde. Nach Ablauf des Cooldowns (2 h) wiederholbar.
- **Auswirkung:** Jedes Konto, das älter als 24 h ist, kann von außen 1 h lang an allen schreibenden Aktionen gehindert
  werden. Owner und Admins sind nicht ausgenommen (keine Rollen-Ausnahme, nur `AUTO_PUNISHMENT_WHITELIST`): Während
  eines Angriffs kann das Team nicht moderieren, keine Bans setzen, keine Einstellungen ändern. Legt ein Admin über
  die Oberfläche eine schärfere Regel an (`temp_ban`/`permanent_ban` für `brute_force_login`, erlaubt laut
  `shared/schema.ts:613`), kann der Angreifer damit beliebige Konten sperren.
- **Wann scharf:** Code-Standard (`DRY_RUN` nur bei exakt `"true"`) = strafend. `docker-compose.yml:99` setzt
  `${AUTO_PUNISHMENT_DRY_RUN:-true}`, `.env.example:95` ebenfalls `true`. Scharf ist es also bei jeder Installation
  ohne diese Variable (manueller Start mit eigener `.env`, systemd/PM2 aus `DEPLOYMENT.md` ohne kopierte
  `.env.example`) und bei jedem, der Auto-Punishment wie vorgesehen einschaltet (`false`).
- **Ursache:** (1) Fehlgeschlagene Logins werden dem Zielkonto zugerechnet, obwohl der Angreifer es frei wählt;
  die „Strafe“ trifft also das Opfer statt die Quelle. (2) Dedup in `createAnomaly` und Cooldown in `evaluateRule`
  sind Prüfen-dann-Schreiben ohne Sperre, und die Erkennung läuft für einen Batch parallel.
- **Fix:** An der Wurzel: Für Anomalien, deren Auslöser ein Dritter sein kann (`brute_force_login`), nie das Zielkonto
  bestrafen; stattdessen die Quelle (IP/Gerät) drosseln bzw. nur benachrichtigen. Staff-Rollen grundsätzlich von
  Auto-Punishment ausnehmen. Dedup und Cooldown atomar machen: `pg_advisory_xact_lock(<ns>, userId)` in
  `createAnomaly` und `evaluateRule` (wie in `content-storage.ts:37`) oder ein partieller Unique-Index
  (`user_id, anomaly_type` für offene Anomalien), und die Erkennung pro Batch sequenziell ausführen. Code-Standard auf
  Dry-Run umdrehen (`!== 'false'`).

### [LOGIC-INFRA-2] `TRUST_PROXY=true` + Port 5000 auf allen Interfaces: Clients über docker-proxy/privates Netz wählen `req.ip`
- **Schweregrad:** Medium
- **Status:** Bestätigt für den Mechanismus und die Folgen (docker-proxy-Pfad und vertraute Quelladresse nachgestellt);
  Verdacht für externe IPv6-Clients (Testhost hat kein IPv6).
- **Ort:** `server/index.ts:31-36`, `docker-compose.yml:90, 107-108`, `.env.example:60-70`, `DEPLOYMENT.md:270`
- **Code:**
  ```ts
  if (trustProxy === "true") app.set("trust proxy", "loopback, linklocal, uniquelocal");
  ```
  ```yaml
  TRUST_PROXY: ${TRUST_PROXY:-true}
  ports:
    - "5000:5000"
  ```
- **Nachstellung:** (a) Docker 29 (`docker run -p 5900:5000`, gleiche `trust proxy`-Einstellung, `echo/echo.cjs`):
  ```
  über 127.0.0.1:5900 (docker-proxy):  {"socket":"172.17.0.1","ip":"6.6.6.6","xff":"6.6.6.6"}   ← gefälschte IP übernommen
  über Host-IP 192.0.2.2:5900 (iptables-DNAT): {"socket":"192.0.2.2","ip":"192.0.2.2"}           ← XFF ignoriert
  ```
  Alles, was über den `docker-proxy` ankommt, hat die Bridge-Gateway-Adresse 172.x.0.1 (uniquelocal = vertraut).
  Das gilt für Verbindungen vom Host selbst und laut Docker-Dokumentation auch für **IPv6-Clients** auf einem
  Dual-Stack-Host, deren Verbindung der docker-proxy auf das IPv4-only-Compose-Netz umsetzt (nicht nachgestellt,
  kein IPv6 im Testsystem), außerdem für Docker Desktop und rootless Docker. Ohne Docker gilt es für jeden Client
  im selben LAN/VPC (10/8, 172.16/12, 192.168/16, fc00::/7).
  (b) Folgen gegen den echten Server, Verbindung von einer vertrauten Adresse (`xff.mts`):
  ```
  IP-Ban 203.0.113.50 → GET /api/posts mit XFF 203.0.113.50: 403; nur XFF geändert (…51): 200
  admin_ip_allowlist=10.9.9.9 → Owner-Session von 198.18.200.1: 403; dieselbe Session mit XFF 10.9.9.9: 200
  ```
- **Angriff:** Benutzer/Anonymer, dessen Verbindung über eine vertraute Adresse ankommt (IPv6 auf Dual-Stack-Host,
  Docker Desktop, gleiches Netz), setzt pro Request einen anderen `X-Forwarded-For`.
- **Auswirkung:** IP-Bans umgehen, `admin_ip_allowlist` umgehen (mit gestohlener Admin-Session), alle Per-IP-Limits
  (`authLimiter`, `strictAuthLimiter` → Massenregistrierung, `passwordChangeLimiter`, `apiLimiter`, `aiLimiter`,
  Admin-Limiter) aushebeln, fremde IPs in `activity_logs`/`access.log` schreiben. `X-Forwarded-Proto` ist ebenso
  fälschbar (`req.secure`). Die Aussage in `.env.example:62` („Clients … cannot fake their address“) stimmt nur für
  IPv4 über iptables-DNAT; `DEPLOYMENT.md:270` nennt das Problem selbst, die ausgelieferte Compose-Datei veröffentlicht
  den Port trotzdem auf allen Interfaces.
- **Ursache:** Vertrauen nach Adressklasse statt nach konkretem Proxy, kombiniert mit einem auf allen Interfaces
  veröffentlichten Port.
- **Fix:** In `docker-compose.yml` `"127.0.0.1:5000:5000"` (Proxy auf dem Host) bzw. Port gar nicht veröffentlichen
  und den Proxy ins Compose-Netz stellen; `TRUST_PROXY=true` durch die konkrete Proxy-Adresse/Hop-Zahl ersetzen
  (z. B. Proxy-Container-IP oder `1`) und den Standard in Compose auf `false` setzen, bis ein Proxy konfiguriert ist.
  Die Admin-Allowlist zusätzlich an `req.socket.remoteAddress` bzw. den Proxy koppeln.

### [LOGIC-INFRA-3] Login-Sperre pro Konto: jeder sperrt jedes Konto beliebig lange aus
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Ort:** `server/auth.ts:113-114, 511-527`
- **Code:**
  ```ts
  const loginFailures = new FailureCounter(20, 15 * 60 * 1000);
  if (key && loginFailures.isLocked(key)) { ...; return res.status(429).send("Too many login attempts ...") }
  ```
- **Angriff (anonym, eine IP, `lockout.mts`):** 20 falsche Passwörter für den Benutzernamen des Opfers
  (genau das `authLimiter`-Budget einer IP) → Opfer von anderer IP mit **richtigem** Passwort: `429`; auch mit
  anderer Groß-/Kleinschreibung `429`. Alle 15 min erneut 20 Requests halten die Sperre dauerhaft.
- **Auswirkung:** Gezielte, dauerhafte Aussperrung beliebiger Konten (auch Owner) von neuen Logins; bestehende
  Sessions laufen weiter. Kombiniert mit LOGIC-INFRA-1 (Freeze) und LOGIC-INFRA-2 (beliebig viele IPs) ohne Aufwand.
- **Ursache:** Der Zähler hängt nur am Kontonamen; jeder darf ihn erhöhen.
- **Fix:** Sperre an Konto **und** Quelle koppeln (Schlüssel `konto+IP`/`konto+Gerätecookie`), Logins von Geräten mit
  gültigem `ov_device`-Cookie dieses Kontos nicht sperren, statt harter Sperre progressive Verzögerung/CAPTCHA.

### [LOGIC-INFRA-4] `ws` 8.22.0 mit Pong-Speicher-DoS erreichbar
- **Schweregrad:** Medium (DoS durch angemeldete Nutzer)
- **Status:** Verdacht (nicht nachgestellt: Speicher-DoS gegen den Server wurde bewusst nicht ausgeführt)
- **Ort:** `package-lock.json` (`ws@8.22.0`), `server/routes/index.ts:324, 369-371`, `server/services/websocket.ts:56-63`
- **Code:** `const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });` – automatische Pongs sind aktiv
  (Standard), kein Verbindungslimit pro Benutzer, kein Heartbeat.
- **Angriff:** Eingeloggter Benutzer öffnet `/ws` (Origin darf fehlen) und sendet Ping-Frames, liest aber nichts;
  laut GHSA-37g9-w4hg-h9qr (betrifft 8.0.0–8.22.2) puffert der Server die Pongs unbegrenzt. Mehrere Verbindungen
  pro Konto sind erlaubt.
- **Auswirkung:** Speichererschöpfung des gesamten Prozesses.
- **Ursache:** Veraltete Abhängigkeit; `npm audit --omit=dev` meldet sie als „high“, Fix ohne Major-Sprung verfügbar.
- **Fix:** `ws` auf ≥ 8.22.3 aktualisieren; zusätzlich Verbindungslimit pro Benutzer und Ping/Pong-Heartbeat mit
  Timeout in `server/routes/index.ts` / `server/services/websocket.ts`.

### [LOGIC-INFRA-5] Stress-Tests im Produktionsprozess: Admin mit `stress_test` bringt den Dienst zum Absturz
- **Schweregrad:** Medium
- **Status:** Verdacht (aus dem Code; nicht ausgeführt, weil der Test den Prozess absichtlich zum Absturz bringt)
- **Ort:** `server/services/stress-tests/memory-leak-test.ts:9-46`, `server/services/stress-tests/cpu-stress.ts:35-52`,
  `server/routes/security.ts:13-16, 45-48`, `server/routes/index.ts:235-251, 307`
- **Code:**
  ```ts
  const intensityMap = { low: 10, medium: 50, high: 200, extreme: 500 };   // MB pro Schritt
  const interval = setInterval(() => { const chunk = Buffer.alloc(mbPerStep * 1024 * 1024, 'leak'); this.leakedMemory.push(chunk); }, 2000);
  await new Promise(resolve => setTimeout(resolve, testDuration));        // bis 300 s, prüft isCancelled nie
  ```
- **Angriff:** Admin mit Recht `stress_test` (oder dessen gestohlene Session): `POST /api/security/stress-test/memory-leak`
  `{"intensity":"extreme","duration":300}` → bis zu 75 GB Allokation im Server-Prozess; Abbruch der Verbindung stoppt
  den Test nicht. `cpu-intensive` blockiert den Event-Loop; `authentication`/`api-endpoints`/`concurrent-users`
  feuern gegen fest kodiertes `http://localhost:5000` (falscher Port/Host möglich, POSTs ohne CSRF-Token → 403-Flut,
  `/api/upload` existiert nicht). `/api/security` liegt außerhalb der Admin-IP-Allowlist (nur `/api/admin`).
- **Auswirkung:** OOM-Absturz bzw. Ausfall des Produktionsdienstes für alle Nutzer.
- **Ursache:** Last- und Missbrauchstests laufen im selben Prozess wie die Anwendung und sind als Feature in
  Produktion erreichbar.
- **Fix:** Stress-Test-Router in Produktion nicht registrieren (z. B. nur bei `ENABLE_STRESS_TESTS=true` und
  `NODE_ENV!=='production'`); Lasttests extern (k6/autocannon) gegen eine Staging-Instanz. Mindestens:
  `isCancelled` in allen Tests prüfen, Speichertest entfernen, Allowlist auch auf `/api/security` anwenden.

### [LOGIC-INFRA-6] Multipart ohne Feldanzahl-Limit: Speicher-DoS durch angemeldete Nutzer
- **Schweregrad:** Medium
- **Status:** Verdacht (nicht nachgestellt: der Test hätte den Server mit Hunderten MB belastet; abgeleitet aus
  `multer@2.5.0`/`busboy@1.6.0`: `fields`/`parts` ohne Vorgabe = unbegrenzt, `fieldSize` Standard 1 MB)
- **Ort:** `server/utils/file-upload.ts:204` (Theme-Hintergrund), `server/utils/file-upload.ts:238` (Profilbild);
  zum Vergleich begrenzt: `server/utils/file-upload.ts:171` (Posts)
- **Code:**
  ```ts
  limits: { fileSize: 5 * 1024 * 1024 }                 // themeBackgroundUpload
  limits: { fileSize: PROFILE_IMAGE_MAX_BYTES, files: 1 } // profileUpload
  ```
- **Angriff (Benutzer):** `POST /api/profile-upload` bzw. `/api/user/themes/background` mit Tausenden Textfeldern à
  1 MB; multer sammelt alle in `req.body` (Speicher), erst danach antwortet die Route mit 400. Kein globales
  Body-Limit für Multipart, `apiLimiter` zählt nur Requests.
- **Auswirkung:** Speichererschöpfung/Absturz durch wenige parallele Requests.
- **Ursache:** Limits nur für Dateigröße gesetzt.
- **Fix:** Zentral eine gemeinsame Multer-Limit-Vorgabe für alle drei Konfigurationen
  (`fields: 10, fieldSize: 16 KB, parts: 12, files: 1`), dazu ein Größenlimit vor dem Parser (z. B.
  `Content-Length`-Prüfung bzw. `client_max_body_size` im Proxy).

### [LOGIC-INFRA-7] Karma-Farming über Selbst-Likes; Löschen nimmt Karma nicht zurück
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/routes/comments.ts:102-103`, `server/routes/posts.ts:434-435`, `server/storage/content-storage.ts:253-277`
  (`deletePost` ohne Karma-Korrektur), `server/routes/communities.ts:46-52` (Schwelle 200)
- **Code:**
  ```ts
  const karmaTarget = viewerIsShadowBanned(req) ? null : commentAuthor?.id ?? null;   // auch wenn Autor == Liker
  ```
- **Angriff (neuer Benutzer, `karma.mts`):** eigenen Post liken (+1), 210× Kommentar schreiben + eigenen Kommentar
  liken (Kommentare haben keinen Cooldown), dann den Post löschen:
  ```
  start karma 0 → after liking OWN post: 1 → after 210 self-liked comments (4572 ms): 211
  DELETE own post 204 -> karma 211 (Kommentare und Likes gelöscht, Karma bleibt)
  create community (needs karma 200): 201
  ```
- **Auswirkung:** Die Karma-Schwelle für das Anlegen von Communities ist in Sekunden umgangen; Karma (öffentlich im
  Profil) ist frei manipulierbar, Spuren lassen sich durch Löschen beseitigen. Ebenso bleibt Karma aus fremden Likes
  nach Löschung des Posts bzw. nach Report-Auflösung (`server/routes/reports.ts:120-126` → `deletePost`) erhalten.
- **Ursache:** Kein Ausschluss des Autors bei Karma-Gutschrift; `deletePost` löscht Likes und Kommentare ohne die
  zugehörige Karma-Rückbuchung (nur `DELETE /api/comments/:id` bucht zurück, nicht atomar).
- **Fix:** In `togglePostReaction`/`toggleCommentLike` bei `userId === authorId` kein Karma; Karma-Rückbuchung für
  Post-, Kommentar- und Like-Löschung in derselben Transaktion wie das Löschen (`deletePost`, `deleteComment`).

### [LOGIC-INFRA-8] Race Conditions ohne Unique-Index oder Sperre
- **Schweregrad:** Low
- **Status:** Bestätigt (`race.mts`, je 20 parallele Requests desselben Benutzers)
- **Ort / Code:**
  - Follow: `server/routes/users.ts:68-83` prüft `isFollowing`, dann `followUser` mit `onConflictDoNothing()`
    (`server/storage/user-storage.ts:400-403`); auf `followers` gibt es **keinen** Unique-Index (nur
    `followers_follower_following_idx`, `migrations/0004_hot_indexes.sql:49`). Ergebnis: `200×19`, **19 Zeilen**,
    **19 `new_follower`-Benachrichtigungen**, `GET /api/followers` listet A 19-mal.
  - Beitrittsanfrage private Community: `server/routes/communities.ts:149-177`, `addJoinRequest`
    (`server/storage/community-storage.ts:413-421`), kein Unique-Index auf `community_join_requests`. Ergebnis:
    **18 Anfragen**, **18 Benachrichtigungen** an jeden Owner/Moderator.
  - Ticket-Status (Owner, 6 parallele PATCH): `server/services/ticket-service.ts:214-246` liest `current`, schreibt
    später; Historie `open>in_progress, open>on_hold, open>resolved, on_hold>closed, closed>in_progress` (verlorene
    Updates, widersprüchliche Historie). Eigener Ticket-Abschluss 10× parallel: 5 Historien-Einträge, 5 System-Kommentare.
  - Bans: 10 parallele `POST /api/admin/bans` (gleicher Nutzer/Typ) → 10 aktive Zeilen.
  - Anomalie-Dedup/Regel-Cooldown: siehe LOGIC-INFRA-1.
- **Angriff:** Benutzer sendet dieselbe Aktion parallel.
- **Auswirkung:** Benachrichtigungs-Spam (Follow, Beitrittsanfragen), verfälschte Listen/Zähler, inkonsistente
  Ticket-Historie (Moderator-Performance-Kennzahlen nutzen sie).
- **Ursache:** Prüfen-dann-Schreiben ohne DB-Constraint bzw. Sperre; `onConflictDoNothing()` ohne passenden
  Unique-Index ist wirkungslos.
- **Fix:** Unique-Indizes `followers(follower_id, following_id)`, partiell `community_join_requests(community_id,
  user_id) WHERE status='pending'`, Benachrichtigung nur bei tatsächlich eingefügter Zeile (`returning()`);
  Ticket-Update als bedingtes `UPDATE … WHERE status = <alter Status>` bzw. `SELECT … FOR UPDATE` in einer
  Transaktion; für Bans ein partieller Unique-Index auf aktive Bans je `(ban_type, user_id)`.

### [LOGIC-INFRA-9] Erwähnungen: private Inhalte in Benachrichtigungen von Nicht-Mitgliedern; unbegrenzter Fan-out
- **Schweregrad:** Low
- **Status:** Bestätigt (`mention.mts`)
- **Ort:** `server/services/notification-service.ts:83-108`, Aufrufe `server/routes/posts.ts:225`, `server/routes/comments.ts:54-57`
- **Code:**
  ```ts
  if (user && user.id !== actorId && !notifiedUserIds.has(user.id)) {
    await this.notify({ userId: user.id, ..., preview: content.slice(0, 100), ... });
  ```
- **Angriff:** (a) Mitglied einer privaten Community erwähnt einen Außenstehenden in einem Community-Post:
  ```
  non-member GET /api/posts/:id: 404
  non-member notification preview: mention_post "@… internal: the launch date is 2027-03-01 …"
  ```
  (b) Ein Kommentar mit `@a @b @c …` benachrichtigt jeden genannten Nutzer (6 von 6 nachgestellt); bei 10 000 Zeichen
  sind es tausende, je eine sequenzielle DB-Abfrage, ohne Limit.
- **Auswirkung:** Bis zu 100 Zeichen privater Community-Inhalte gehen an Nicht-Mitglieder (auch per WebSocket-Push);
  Massen-Benachrichtigungs-Spam und Lastverstärkung.
- **Ursache:** `notifyMentions` prüft weder Sichtbarkeit (`canViewPost`) noch die Anzahl der Erwähnungen.
- **Fix:** In `notifyMentions` nur Empfänger benachrichtigen, für die `canViewPost` gilt; Anzahl Erwähnungen pro
  Inhalt begrenzen (z. B. 10) und Benutzer in einer Abfrage laden.

### [LOGIC-INFRA-10] IP-Ban und Freeze gelten nicht für WebSocket
- **Schweregrad:** Low
- **Status:** Bestätigt (`ws-ban.mts`)
- **Ort:** `server/routes/index.ts:358-371`
- **Code:**
  ```ts
  if (!user || currentSession.authStamp !== passwordStamp(user.password) || (await isAccountBanned(user))) return reject('401 Unauthorized');
  ```
- **Angriff (IP-gebannter, eingefrorener Benutzer):** `GET /api/user` → 403; WebSocket-Upgrade mit derselben IP und
  Session → `OPEN`, anschließend erhält der Client Benachrichtigungen (Push mit Akteur und Vorschautext).
- **Auswirkung:** IP-/Geräte-Bans sperren den Echtzeitkanal nicht; ein gesperrtes Gerät liest weiter
  Benachrichtigungen inkl. DM-Vorschauen mit.
- **Ursache:** Upgrade prüft nur den Account-Ban, nicht `banCheckMiddleware` (IP, `ov_device`, Freeze).
- **Fix:** Die Ban-Prüfung aus `server/middleware/ban-check.ts` als Funktion auslagern und beim Upgrade aufrufen;
  bei neuen Bans/Freeze offene Sockets schließen (`closeUserSockets`).

### [LOGIC-INFRA-11] Ohne `NODE_ENV` Stacktraces mit absoluten Pfaden
- **Schweregrad:** Low
- **Status:** Bestätigt (zweite Instanz auf Port 5177 ohne `NODE_ENV`, danach beendet)
- **Ort:** `server/index.ts:244-252` (`globalErrorHandler` vor `serveStatic` registriert), `server/vite.ts:139-153`,
  `DEPLOYMENT.md:348-349` (`pm2 start dist/index.js` ohne `NODE_ENV`)
- **Angriff (anonym):** `GET /assets/%E0%A4%A`
  ```
  NODE_ENV=production: 400 "<pre>Bad Request</pre>"
  NODE_ENV ungesetzt:   400 "<pre>URIError: Failed to decode param … at decode_param (/home/user/Open-Verse/node_modules/express/lib/router/layer.js:172:12) …"
  ```
- **Auswirkung:** Offenlegung von Installationspfad, Modulversionen, Stack; Logger läuft im Debug-Modus. Der in
  `DEPLOYMENT.md` empfohlene PM2-Start setzt kein `NODE_ENV`, `.env.example` auch nicht.
- **Ursache:** Fehler aus `serveStatic`/SPA-Fallback erreichen nur Express' Standard-Handler, der außerhalb von
  `production` Stacktraces ausgibt.
- **Fix:** `globalErrorHandler` als letzte Middleware **nach** `serveStatic`/`setupVite` registrieren; `NODE_ENV=production`
  in `.env.example` und im PM2-Beispiel (`pm2 start … --env production` bzw. `ecosystem`-Datei) setzen.

### [LOGIC-INFRA-12] Auto-Punishment halb verdrahtet
- **Schweregrad:** Low
- **Status:** Verdacht (aus dem Code)
- **Ort:** `server/services/anomaly-detector.ts:331-337` (kein `ipAddress`/`deviceFingerprint` übergeben),
  `server/services/auto-punishment-engine.ts:147-219` (kein `case 'hardware_ban'`), `:202-218` (`ip_ban` nur mit IP),
  `:221-225, 236-247` (Anomalie trotzdem `resolved`, Ausführung `success=1`), `:57-66` (keine Stufen `low`/`medium`,
  erlaubt in `shared/schema.ts:619`), `server/services/activity-logger.ts:144-152` (`checkApiAbuse` nie aufgerufen)
- **Code:**
  ```ts
  autoPunishmentEngine.evaluate({ id: inserted.id, userId: params.userId, anomalyType: params.type, severity: params.severity, evidence: params.evidence || {} })
  ```
- **Auswirkung:** Die Standardregeln „Kritischer Brute Force → IP-Ban“ und „API-Abuse → Shadowban“ greifen nie;
  `hardware_ban`-Regeln tun nichts. Das Admin-Dashboard zeigt trotzdem erfolgreiche Ausführungen, Anomalien gelten
  als erledigt. Schwellen `low`/`medium` werden still als `warning` behandelt.
- **Ursache:** Unvollständige Implementierung.
- **Fix:** IP und Geräte-ID in den Anomalie-Kontext aufnehmen (aus dem Activity-Log), `hardware_ban` implementieren
  oder aus `AUTO_PUNISHMENT_ACTIONS` entfernen, nicht ausgeführte Aktionen als `success=0` mit Grund buchen,
  `severityOrder` an das Schema angleichen, `checkApiAbuse` anschließen oder die Regel entfernen.

### [LOGIC-INFRA-13] Kein HSTS
- **Schweregrad:** Low
- **Status:** Bestätigt (Antwort-Header von `/`, `/api/*`, `/uploads/*` ohne `Strict-Transport-Security`)
- **Ort:** `server/index.ts:65` (`hsts: false`), `DEPLOYMENT.md:272-291, 380-398` (Nginx-Beispiele ohne HSTS)
- **Auswirkung:** SSL-Stripping beim ersten Besuch bzw. nach Ablauf; das Session-Cookie ist bei `REQUIRE_HTTPS=false`
  (Compose-Standard, `docker-compose.yml:91`) nur „auto“-secure.
- **Ursache:** HSTS wird dem Proxy überlassen, die mitgelieferten Proxy-Beispiele setzen es nicht.
- **Fix:** `hsts: { maxAge: 31536000, includeSubDomains: true }` aktivieren, wenn `REQUIRE_HTTPS=true`, und
  `add_header Strict-Transport-Security … always;` in die Nginx-Beispiele.

### [LOGIC-INFRA-14] Docker-Härtung
- **Schweregrad:** Low
- **Status:** Verdacht (Konfiguration gelesen; Image nicht gebaut)
- **Ort:** `Dockerfile:5, 26, 31, 51-55`, `docker-compose.yml:61-112`
- **Code:**
  ```dockerfile
  FROM node:20-alpine AS runner
  RUN apk add --no-cache python3 make g++
  ... && chown -R appuser:appgroup /app/dist
  ```
- **Befunde:** (1) Node 20 ist seit 30.04.2026 End-of-Life (keine Sicherheitsupdates). (2) Compiler/Python bleiben im
  Laufzeit-Image (nur für `npm ci` nötig). (3) `/app/dist` gehört `appuser`: der laufende Prozess kann seinen
  eigenen Code überschreiben (Persistenz nach einem Dateischreib-Fehler). (4) Compose: Port auf allen Interfaces
  (siehe LOGIC-INFRA-2), kein `read_only: true`, kein `cap_drop: [ALL]`, kein `security_opt: [no-new-privileges:true]`,
  keine Speicher-/PID-Limits (verstärkt LOGIC-INFRA-4/5/6); `/app/logs` ohne Volume (Logs gehen beim Neuerstellen
  verloren). (5) `tailwindcss-animate` (Build-Werkzeug) steht in `dependencies` und zieht `tailwindcss`/`sucrase`/
  `glob`/`cross-spawn` ins Produktions-Image.
- **Auswirkung:** Größere Angriffsfläche und fehlende Begrenzung im Fehlerfall.
- **Fix:** `node:22-alpine` (oder 24 LTS); `npm ci --omit=dev` in einer eigenen Stage mit Toolchain und nur
  `node_modules` kopieren; `dist` root-eigen und nur lesbar; in Compose `read_only: true` + `tmpfs: /tmp`,
  `cap_drop: [ALL]`, `no-new-privileges`, `mem_limit`/`pids_limit`, Volume für `/app/logs`, Port nur an 127.0.0.1;
  Build-Pakete nach `devDependencies`.

### [LOGIC-INFRA-15] Ban-Check „fail-open“ und DB-Abfrage für jede statische Datei
- **Schweregrad:** Low
- **Status:** Verdacht (aus dem Code; DB-Fehler nicht injiziert)
- **Ort:** `server/middleware/ban-check.ts:60-74, 125-128`, `server/routes/index.ts:132, 146`
- **Code:**
  ```ts
  } catch (error) { logger.error('security', "[BanCheck] ban lookup failed", error); next(); }
  ```
- **Auswirkung:** Bei DB-Fehlern/Timeouts (z. B. unter Last, `statement_timeout` 15 s) passieren gebannte Clients.
  Jeder Request, auch `/assets/*`, `/locales/*`, `/` (ohne `apiLimiter`, der nur für `/api` gilt), löst eine
  Ban-Abfrage aus: anonyme Lastverstärkung auf den Pool (10 Verbindungen).
- **Fix:** Bei Fehlern für schreibende/authentifizierte Requests 503 statt `next()`; aktive Bans im Speicher cachen
  (kurze TTL) statt pro Request zu fragen; statische Dateien vor dem Ban-Check ausliefern oder ebenfalls limitieren.

### [LOGIC-INFRA-16] Keine Inhalts-Limits für Kommentare, Nachrichten, Tickets, Follows
- **Schweregrad:** Low
- **Status:** Bestätigt (420 Schreib-Requests in 4,6 s in `karma.mts` ohne 429)
- **Ort:** `server/routes/comments.ts:21`, `server/routes/messages.ts:18`, `server/routes/tickets.ts:122, 214`,
  `server/routes/users.ts:54`, `server/routes/reports.ts:28`, `server/routes/communities.ts:39`; einziges Limit
  `server/routes/index.ts:125-132` (1000/15 min/IP, In-Memory)
- **Auswirkung:** Kommentar-/Ticket-/Benachrichtigungs-Spam (mit LOGIC-INFRA-9 an beliebig viele Nutzer); die
  Anomalie-Erkennung (`spam_content`, 25 in 5 min) führt bei neuen Konten nur zu einer Warnung. Mit LOGIC-INFRA-2
  auch das IP-Limit umgehbar. Limiter sind prozesslokal (Neustart setzt zurück).
- **Fix:** Zentrale Limiter pro **Konto** (nicht IP) für schreibende Inhalts-Routen (z. B. Kommentare 10/min,
  DMs 30/min, Tickets 5/h, Follows 60/h), gemeinsamer Store (Postgres/Redis) bei mehreren Instanzen.

### [LOGIC-INFRA-17] Hilfsskripte mit Secret-Präfixen, festem Dev-Secret und festen Passwörtern
- **Schweregrad:** Low
- **Status:** Verdacht (Skripte gelesen, nicht ausgeführt, weil sie Secret-Präfixe ausgeben)
- **Ort:** `scripts/debug-env.ts:19, 31-34`; `scripts/start-dev.bat:4` (fester `SESSION_SECRET`, Art: Dev-Platzhalter;
  ebenso in der Historie in `.agent/workflows/test-ban-system.md`, Commit `d170e95`); `scripts/seed-testdata.ts:27, 67`
  (feste Klartext-Passwörter für Testkonten, keine `NODE_ENV`-Sperre)
- **Code:**
  ```ts
  console.log(`${k}: ${val ? (val.length > 5 ? val.substring(0, 5) + '...' : val) : 'undefined'}`); // *SECRET*, DATABASE_*
  const safeContent = content.substring(0, 500).replace(/=[^ \n]{4,}/g, '=********');                 // Werte mit Leerzeichen/≤3 Zeichen bleiben sichtbar
  ```
- **Auswirkung:** Gibt jemand die Ausgabe (z. B. im Support) weiter, verliert `SESSION_SECRET` 5 Zeichen Entropie;
  Werte ≤ 5 Zeichen erscheinen vollständig, Werte mit Leerzeichen/Anführungszeichen teilweise. Ein mit
  `start-dev.bat` gestarteter, erreichbarer Server hat ein öffentlich bekanntes Session-Secret (Session-Fälschung).
  Seed-Konten mit bekannten Passwörtern, falls gegen Produktion ausgeführt. Nicht im Docker-Image (Runner kopiert
  `scripts/` nicht).
- **Fix:** `debug-env.ts` nur noch „gesetzt/nicht gesetzt + Länge“ ausgeben; `start-dev.bat` zufälliges Secret
  erzeugen oder aus `.env` lesen; `seed-testdata.ts` mit Abbruch bei `NODE_ENV=production` und zufälligen Passwörtern.

### [LOGIC-INFRA-18] Vite-Dev-Server im Entwicklungsmodus netzweit erreichbar (bekannte Advisories)
- **Schweregrad:** Low (nur bei `NODE_ENV=development`)
- **Status:** Verdacht (nicht nachgestellt; Entwicklungsmodus nicht gestartet)
- **Ort:** `server/vite.ts:44-71` (`allowedHosts: true`), `server/index.ts:255` (`HOST` Standard `0.0.0.0`),
  `package-lock.json` (`vite` im Bereich 4.0.0–6.4.5, `npm audit`: GHSA-p4f5-76q4-ffq7 „network-exposed dev server
  permits RCE“, GHSA-8g5g-mxqh-grgj `server.fs.deny`-Bypass)
- **Auswirkung:** Wer den Server im Entwicklungsmodus auf einem erreichbaren Host startet, öffnet die Vite-Middleware
  inkl. `/@fs/` für das Netz.
- **Fix:** `vite` aktualisieren; im Entwicklungsmodus `HOST` standardmäßig `127.0.0.1`, `allowedHosts` nicht `true`.

### [LOGIC-INFRA-19] Eingecheckte Upload-Datei trotz `.gitignore`
- **Schweregrad:** Low
- **Status:** Bestätigt (`git ls-files uploads` → `uploads/1768573333039-416129528.png`, Commit `d170e95`)
- **Ort:** `uploads/1768573333039-416129528.png`, `.gitignore:130`
- **Auswirkung:** Gering: geprüft, ein harmloser Spiel-Screenshot (PNG 589×653, nur Chunks IHDR/sRGB/gAMA/pHYs/IDAT/IEND,
  keine Metadaten, nichts nach IEND). Muster aber riskant: `.gitignore` greift für schon verfolgte Dateien nicht;
  beim lokalen Start wird die Datei unter `/uploads/` ausgeliefert. Nicht im Docker-Image (`.dockerignore:18`).
- **Fix:** `git rm --cached uploads/1768573333039-416129528.png`; CI-Prüfung, dass `git ls-files uploads logs` leer ist.

---

## Geprüft und sauber

- **Post-Reaktionen parallel:** 20× `POST /api/posts/:id/react` → 0 bzw. 1 Zeile, Karma konsistent (`race.mts`);
  Advisory-Lock + Unique-Index `post_likes_user_post_unique` (`server/storage/content-storage.ts:531-546`).
- **Kommentar-Likes parallel:** 21× → 1 Zeile, Karma 1 (`content-storage.ts:562-575`, Unique-Index `comment_likes_user_comment_unique`).
- **Merken parallel:** 20× → 1 Zeile (`saved_posts_user_post_unique`, `content-storage.ts:662`).
- **Reports parallel:** 20× → 1×201, 19×409 (`createReportOnce` mit Advisory-Lock, `content-storage.ts:641-651`).
- **Öffentlicher Community-Beitritt parallel:** 20× → 1 Mitgliedschaft (`community_members_community_user_unique`).
- **Ticket-Nummern parallel:** 10× → 10 verschiedene Nummern, keine 500 (Zufalls-Referenz + Unique + Retry, `ticket-service.ts:64-69, 185-205`).
- **Post-Cooldown parallel:** 10× → 1×201, 9×429 (`createPostWithCooldown`, Lock `content-storage.ts:104-117`).
- **Registrierung gleicher Name parallel:** Unique-Indizes `users_username_lower_unique`/`users_email_lower_unique` + `uniqueViolationField` (`server/auth.ts:392-397`).
- **Freeze über mehrere Sessions:** pro Benutzer in `ban-check.ts:100-121` geprüft, gilt für jede Session; nur
  GET/HEAD und `/api/logout` erlaubt (nachgestellt in LOGIC-INFRA-1).
- **Account-Ban über WebSocket/Session:** `deserializeUser` und Upgrade prüfen `isAccountBanned` (`server/auth.ts:310`, `server/routes/index.ts:366`).
- **Auto-Punishment für neue Konten:** freeze/ban wird bei Konten < 24 h auf Warnung herabgestuft (`auto-punishment-engine.ts:114-121`); bestätigt durch das Spam-Szenario in `karma.mts` (keine Sperre).
- **Massen-Reports gegen ein Opfer:** lösen keine automatische Aktion gegen den Gemeldeten aus (`checkMassAction` zählt nur den Melder, `anomaly-detector.ts:64-101`; keine Regel für `mass_action`).
- **CORS:** fremde Origin, `null`, Präfix-Host (`127.0.0.1:5176.evil.example`) → kein `Access-Control-Allow-Origin`; nur eigene Origin mit Credentials (`server/utils/origins.ts:16-28`, Preflight nachgestellt).
- **CSP/Header:** `script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`, `connect-src` nur eigener Host, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Content-Type-Options`, COOP/CORP, Uploads mit `sandbox`-CSP (Header von `/`, `/api/*`, `/uploads/*`, `/assets/*` geprüft). Einzige Lücke: `Permissions-Policy` fehlt auf `/api/health` und `/uploads/*` (vor `server/routes/index.ts:89` registriert) – ohne Wirkung für JSON/Bilder.
- **Body-Limit JSON:** 1,1 MB → 413 `PAYLOAD_TOO_LARGE` (`server/index.ts:75`); kein `urlencoded`-Parser.
- **Post-Uploads:** `fields: 20, fieldSize: 256 KB, files: 1` (`server/utils/file-upload.ts:171`).
- **Secrets im aktuellen Code:** keine Schlüssel/Passwörter im Servercode; `.env` nie eingecheckt; `.env.example` in allen Versionen nur Platzhalter (geprüft per `git show` über alle Commits, Werte nicht ausgegeben).
- **Secrets in der Git-Historie (141 Commits, `git log -p --all`):** Suche nach SendGrid-/Groq-/GitHub-/AWS-Schlüsseln, privaten Schlüsseln, DB-URLs mit Passwort und Secret-Zuweisungen: keine echten Secrets. Treffer: Code in `server/services/settings.ts` (Commit `e2bb17d`), Platzhalter in `.env.example`, feste Dev-Werte (`scripts/start-dev.bat`, `.agent/workflows/test-ban-system.md`, siehe LOGIC-INFRA-17), Testpasswort des lokalen Audit-Owners im Kommentar von `tests/attacks/authz.attack.test.ts` (Commit `47f20c5`, Testkonto). Nie eingecheckte Dateien vom Typ `.env`, `*.db`, `*.pem`, `*.key`, Logs.
- **npm audit (Produktion: 1 kritisch, 5 hoch, 6 mittel) – Erreichbarkeit:** `ws` erreichbar → LOGIC-INFRA-4. Nicht erreichbar mit Angreifereingaben: `cross-spawn` (nur Windows; nur über `tailwindcss`→`sucrase`→`glob`→`foreground-child`, Build-Zeit), `tar` (nur `sqlite3`→`node-gyp`, Installationszeit), `glob`/`minimatch`/`semver`/`sucrase` (Build/Installation), `follow-redirects` (nur `axios` in Stress-Tests gegen `localhost`, keine Redirects/Credentials), `qs` (Express ruft nur `qs.parse` ohne `comma`-Option auf; `stringify` nirgends; kein `urlencoded`), `i18next` (nur im Client, Ressourcen vom eigenen Server), `zod 3` (Collections durch 1-MB-Body und `.max()` begrenzt, wie in `docs/SECURITY_AUDIT.md` begründet). Dev-Abhängigkeiten: `vite` → LOGIC-INFRA-18; `esbuild`-Dev-Server wird nicht benutzt (nur `esbuild` als Bundler).
- **SQLite-Datei:** außerhalb `uploads` erzwungen, Verzeichnis 0700, Datei + `-wal/-shm/-journal` 0600 (`server/db.ts:842-863`).
- **Logs lokal:** `logs/` 0750, Dateien 0640, root-eigen (`ls -la logs`; `server/logger/index.ts:10-11, 107-117`); `logs/`, `*.log` in `.gitignore`/`.dockerignore`.
- **Docker-Image-Inhalt (statisch):** Runner läuft als `appuser` (`Dockerfile:57`), kopiert nur `dist`, `shared`, `migrations`, `drizzle.config.ts`; `.dockerignore` schließt `.env*`, `*.db`, `uploads/`, `logs/`, `*.pem`, `*.key`, `.git`, `tests/`, `scripts/` (nicht kopiert) aus; `/app/data` 0700, `/app/logs` 0750; Healthcheck nur `/api/health` mit `{"status":"ok"}`; Postgres-Port nicht veröffentlicht.
- **Hinter Nginx (Beispielkonfiguration `DEPLOYMENT.md:280-288`):** `$proxy_add_x_forwarded_for` + Vertrauen nur für private Adressen → `req.ip` = echte öffentliche Client-IP, vom Client vorangestellte private Adressen werden übersprungen (Express wertet von rechts aus; per Docker-Echo-Test für den Proxy-Hop bestätigt). Problem nur beim Direktzugriff (LOGIC-INFRA-2).
- **Debug-Endpunkte:** keine Debug-/Diagnose-Route im Server (`/api/health` liefert nur `status`); `scripts/*.ts` sind nicht über HTTP erreichbar und nicht im Image.

## Nicht geprüft

- **Docker-Image gebaut und im Container geprüft** (Dateirechte von `/app/uploads`, `/app/logs` zur Laufzeit,
  tatsächliche Pakete): nicht versucht; `npm ci` im Build hätte die Paketregistrierung über den Sandbox-Proxy
  gebraucht. Bewertung rein statisch (LOGIC-INFRA-14).
- **Externe IPv6-Clients über den docker-proxy** (LOGIC-INFRA-2): Testhost ohne IPv6; nur der docker-proxy-Pfad über
  Loopback und der DNAT-Pfad über die Host-IP wurden nachgestellt.
- **Speicher-/Verfügbarkeitsangriffe** (LOGIC-INFRA-4, -5, -6): absichtlich nicht ausgeführt, um den Server nicht
  absichtlich zu überlasten; nur aus Code und Advisories abgeleitet.
- **SQLite-Modus** (`USE_SQLITE=true`): Races und Sperren nur gegen PostgreSQL getestet; die SQLite-Pfade sind
  synchron, wurden aber nicht laufen gelassen.
- **Mehrinstanz-Betrieb** (prozesslokale Limiter/Zähler): nicht nachgestellt.

---

Bemerkung zum Testzustand: Testkonto `bfvictim…` (id 2) in `ovp1_logic` ist bis 10:43 UTC eingefroren, mehrere
Testbans (IP 203.0.113.50/.77, Shadow-Bans) laufen nach 1 h ab; `admin_ip_allowlist` wurde wieder geleert.
