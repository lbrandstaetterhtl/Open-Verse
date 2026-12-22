# Phase 1 – Bereich AUTH (Authentifizierung und Sitzungen)

Stand: 2026-12-22, Branch `claude/loving-mccarthy-2qremi`, Testserver Port 5171, Datenbank `ovp1_auth`
(`run-dev.sh`: Produktionsmodus, PostgreSQL 16 mit `C.UTF-8`-Collation, `TRUST_PROXY=true`, `AUTO_PUNISHMENT_DRY_RUN`
nicht gesetzt = Code-Standard). Bibliotheken: passport 0.7.0, passport-local 1.0.0, express-session 1.19.0,
connect-pg-simple 10.0.0, express-rate-limit 8.7.1, bcrypt 6.0.0, ws 8.22.0.

Vollständig gelesen: `server/auth.ts`, `server/middleware/{auth,ban-check,error-handler,monitoring,request-logger}.ts`,
`server/routes/index.ts`, `server/index.ts`, `server/utils/password-hash.ts`, `server/db-migrations.ts`,
`server/storage/user-storage.ts`, `client/src/hooks/use-auth.tsx`, `client/src/lib/queryClient.ts`,
`server/services/websocket.ts`, `server/utils/email.ts`, `server/db-maintenance/{token-hash,account-data}.ts`;
dazu die betroffenen Abschnitte von `server/routes/admin.ts`, `server/services/{anomaly-detector,auto-punishment-engine,auto-punishment-defaults,activity-logger,bulk-action-service,settings}.ts`,
`shared/validation.ts`, `shared/schema.ts`, `node_modules/passport-local/lib/strategy.js`.

Testskripte (alle gegen den eigenen Server): `/tmp/claude-0/s/125366839560/scratchpad/phase1/auth/t1-lockout.ts` …
`t10-restart.ts` (Aufruf: `E2E_BASE_URL=http://127.0.0.1:5171 npx tsx <skript>`).

---

## Findings

### [AUTH-1] Anonyme Fehl-Logins frieren beliebige Konten ein (auch den Owner) und sperren deren Login
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Ort:** `server/services/anomaly-detector.ts:17-58` (Brute-Force-Anomalie auf das **Zielkonto**), `server/services/anomaly-detector.ts:295-337` (Dedup nicht atomar),
  `server/services/activity-logger.ts:120-121` (Prüfungen pro Zeile parallel), `server/services/auto-punishment-defaults.ts:11-22` (Regel „Brute Force → Account einfrieren“),
  `server/services/auto-punishment-engine.ts:21,160-164`, `server/middleware/ban-check.ts:104-115`; Login-Sperre `server/auth.ts:113-114,511-527`
- **Code:**
  ```ts
  // anomaly-detector.ts:36-49 – Fehlversuche zählen pro Zielkonto (userId des angegriffenen Kontos) oder IP
  or(entry.userId ? eq(activityLogs.userId, entry.userId) : sql`1=0`, eq(activityLogs.ipAddress, ip)), ...
  if (countVal >= penaltyThreshold) await this.createAnomaly({ userId: entry.userId, type: 'brute_force_login', severity: countVal >= baseThreshold ? 'critical' : 'high', ... })
  // anomaly-detector.ts:296-310 – "5 min dedup": SELECT … dann INSERT, ohne Sperre/Unique-Index
  // auto-punishment-engine.ts:21
  private readonly DRY_RUN = process.env.AUTO_PUNISHMENT_DRY_RUN === 'true';
  // auth.ts:513-520 – gesperrtes Konto: auch das richtige Passwort wird abgewiesen
  if (key && loginFailures.isLocked(key)) { ...; return res.status(429).send("Too many login attempts, please try again later"); }
  ```
- **Angriff:** (anonym) Benutzername des Opfers ist öffentlich (Profile).
  1. **Einfrieren:** 10 Logins mit falschem Passwort für `routeowner` (eine IP, < 1 s). Der Activity-Logger schreibt die 10
     Zeilen in einem Batch und startet die Anomalie-Prüfung für alle 10 parallel; jede sieht 10 Fehlversuche, der
     „Dedup“ greift wegen der Wettlaufsituation nicht → 3 Anomalien gleichzeitig → Regel „Brute Force → Account einfrieren“
     (`escalateAfterCount: 3`) friert das **Opfer** für 1 h ein. Test `t9-ownerfreeze.ts`:
     `owner row: 1|2026-12-22 10:50:08` → der eingeloggte Owner bekommt auf `POST /api/admin/settings/clear-cache` und
     auf `PATCH /api/admin/users/1 {isFrozen:0}` jeweils `403 ACCOUNT_FROZEN` – er kann sich nicht selbst entsperren.
     Für ein normales Konto (`t7-autofreeze.ts`): nach 10 Fehlversuchen `is_frozen=1`, 3× `freeze` ausgeführt,
     `POST /api/posts` → `403 ACCOUNT_FROZEN`. Voraussetzung: Konto ≥ 24 h alt (im Test per DB zurückdatiert, entspricht
     jedem bestehenden Konto) und `AUTO_PUNISHMENT_DRY_RUN` ≠ `true` (Code-Standard; `docker-compose.yml:99` und
     `.env.example:95` setzen `true`).
  2. **Login-Sperre:** 20 falsche Passwörter von **einer** IP → das Opfer bekommt auch mit richtigem Passwort von einer
     anderen IP `429` (Test `t1-lockout.ts`: `20 wrong logins (one IP): 401×20`, danach `victim right password from other IP -> 429`).
     Sperrfenster 15 min, Angreifer-IP-Fenster ebenfalls 15 min → eine einzige IP hält ein Konto dauerhaft gesperrt.
- **Auswirkung:** Jeder Anonyme kann gezielt Owner und Admins (oder beliebige Nutzer) für 1 h schreibunfähig machen
  (Moderation, Einstellungen, Entsperren unmöglich), nach Ablauf des Cooldowns (2 h) erneut, und neue Logins des Opfers
  dauerhaft verhindern. Kein Login-Wissen nötig, ~10–20 Requests pro Opfer.
- **Ursache:** Fehlgeschlagene Logins werden dem **angegriffenen** Konto zugerechnet und die Auto-Strafe trifft dieses
  Konto statt der Quelle; Strafen sind im Code standardmäßig scharf; Dedup und Cooldown der Anomalie-/Strafen-Kette sind
  Check-then-Insert ohne Sperre; die Login-Sperre ist eine harte Sperre pro Konto ohne Unterscheidung bekannter Geräte.
- **Fix:** An der Wurzel: Fehl-Logins dürfen nie Strafen gegen das Zielkonto auslösen – die Brute-Force-Anomalie nur
  der Quelle (IP/Gerät) zuordnen und die Regel `brute_force_login → freeze` streichen; `DRY_RUN` im Code standardmäßig an
  (`process.env.AUTO_PUNISHMENT_DRY_RUN !== 'false'`); Staff/Owner nie automatisch einfrieren. Dedup/Cooldown atomar
  machen (partieller Unique-Index auf offene Anomalien je `(user_id, anomaly_type)` + `INSERT … ON CONFLICT DO NOTHING`,
  bzw. `pg_advisory_xact_lock`). Login-Sperre: statt harter Kontosperre Zähler pro (Konto, IP) plus progressive
  Verzögerung/CAPTCHA pro Konto; Browser mit einem `ov_device`-Cookie, das sich schon erfolgreich bei diesem Konto
  angemeldet hat, von der Kontosperre ausnehmen.

### [AUTH-2] Konto-Limit beim Login umgehbar: Zugangsdaten im Query-String und Unicode-Varianten des Namens
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Ort:** `server/auth.ts:126-127,511-527`; `node_modules/passport-local/lib/strategy.js:71-72`; `server/storage/user-storage.ts:72-77`
- **Code:**
  ```ts
  // auth.ts:126 – Sperrschlüssel nur aus dem Body, JS-Kleinschreibung
  const accountKey = (username: unknown) => typeof username === "string" && username.trim() ? username.trim().toLowerCase().slice(0, 64) : undefined;
  // auth.ts:512-513 / 526
  const key = accountKey(req.body?.username); if (key && loginFailures.isLocked(key)) …   if (key) loginFailures.fail(key);
  // passport-local strategy.js:71 – Fallback auf req.query
  var username = lookup(req.body, this._usernameField) || lookup(req.query, this._usernameField);
  // user-storage.ts:75 – Datenbank-Kleinschreibung (libc/ICU)
  .where(sql`lower(${users.username}) = lower(${username})`)
  ```
- **Angriff:** (anonym, mehrere IPs – genau der Fall, für den der Kontozähler laut Kommentar `auth.ts:71-74` existiert)
  1. `POST /api/login?username=<opfer>&password=<rate>` mit Body `{}` (CSRF-Token der eigenen Sitzung). Der Body hat
     keinen Namen → `key` ist `undefined` → kein Sperr-Check, kein Zähler; passport-local nimmt die Daten aus dem Query.
     Test `t1-lockout.ts`: 60 falsche Versuche aus 3 IPs → `{"401":60}`, nie `429`; Kontrolle mit Body → `{"401":20,"429":40}`.
     Selbst ein bereits gesperrtes Konto meldet sich über den Query-String an (`locked account, creds in query string -> 200`).
  2. Ohne Query: Jedes `i` im Namen kann durch `İ` (U+0130) ersetzt werden. PostgreSQL `lower()` (glibc, `C.UTF-8`/`en_US.UTF-8`)
     faltet es zu `i` und findet das Konto, JS `toLowerCase()` ergibt `i̇` → eigener Zähler. Test: 20 Fehlversuche mit
     `victim4_…`, danach 20 weitere mit `v\u0130ctim4_…` → alle `401` statt `429` (40 Versuche gegen ein Konto).
     Pro `i` verdoppelt sich die Zahl der Varianten.
- **Auswirkung:** Die Kontogrenze (20 / 15 min) fällt weg; es bleibt nur das IP-Limit (20 / 15 min / IP). Verteiltes
  Passwort-Raten und Credential Stuffing gegen einzelne Konten (auch Owner) ist unbegrenzt skalierbar. Passwörter im
  Query-String landen zudem in Logs vorgeschalteter Proxys (die App selbst loggt keine Query-Parameter, `server/logger/index.ts:322`).
- **Ursache:** Der Login-Body wird nicht validiert (`loginSchema`, `shared/validation.ts:103`, ist ungenutzt); der
  Sperrschlüssel wird aus anderen Daten gebildet als die, mit denen passport-local und die DB das Konto finden.
- **Fix:** Vor `passport.authenticate` den Body strikt validieren (`username` = `usernameField`-Regel ASCII 3–30,
  `password` String ≤ 1024) und Requests mit `username`/`password` im Query mit 400 abweisen; passport nur die validierten
  Werte geben (eigene Verify-Funktion statt passport-local oder `req.query` leeren). Den Sperrschlüssel aus dem
  **gefundenen Konto** bilden (`u:<user.id>`; für unbekannte Namen der validierte ASCII-Name), damit Schreibvarianten
  nie einen eigenen Zähler bekommen. Dieselbe Normalisierung (ASCII-only) bei `getUserByUsername`/`getUserByEmail`.

### [AUTH-3] WebSockets bleiben nach Account-Ban, Konto-Löschung und Idle-Timeout offen
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/routes/admin.ts:686-732` (`createBan`), `server/routes/admin.ts:304-350` (Löschung), `server/services/bulk-action-service.ts:56-100`,
  `server/services/auto-punishment-engine.ts:184-199`, `server/auth.ts:196-198` (Idle-Timeout), `server/auth.ts:294-313` (`deserializeUser`),
  `server/services/websocket.ts:80-86` (Kommentar nennt „ban, deletion“, Aufruf nur in `server/auth.ts:684`)
- **Code:**
  ```ts
  // websocket.ts:80 – einziger Aufrufer ist die Passwortänderung (auth.ts:684)
  /** Password change, ban, deletion: close the user's sockets (optionally keeping one session's). */
  export function closeUserSockets(userId: number, reason = "Session ended", exceptSessionId?: string) { … }
  // auth.ts:198 – Idle-Timeout meldet nur die HTTP-Sitzung ab
  return req.logout((err) => next(err));
  ```
- **Angriff:** (gebannter / gelöschter / abgelaufener Benutzer mit offenem Tab) Test `t3-session.ts`/`t4-expiry.ts`:
  Owner bannt Benutzer → HTTP `GET /api/user` = 401, ein **neuer** Socket wird abgewiesen (401), der bestehende Socket
  bleibt `readyState 1` und empfängt danach `{"type":"notification",…,"type":"new_follower"…}`. Gelöschtes Konto:
  HTTP 401, Socket offen, empfängt `{"type":"new_post","postId":1}`. Idle-Timeout (5 min, `lastSeen` zurückgesetzt):
  HTTP 401, Socket offen, empfängt Benachrichtigungen. Rollenentzug ist **nicht** betroffen: Staff-Ereignisse
  (`new_report`, private Communities) werden bei jedem Senden gegen die DB-Rolle geprüft (`server/routes/reports.ts:73-77`,
  `server/utils/community-access.ts:143-151`); Test: degradierter Admin erhält nichts.
- **Auswirkung:** Ein gesperrter Benutzer liest weiter in Echtzeit seine Benachrichtigungen (inkl. bis zu 100 Zeichen
  Vorschau neuer Direktnachrichten, Erwähnungen, Kommentare) und öffentliche Post-IDs, ohne zeitliche Grenze (kein
  Heartbeat, keine Re-Validierung). Der Ban wirkt für diesen Kanal nicht.
- **Ursache:** Das Schließen von Sockets hängt an einzelnen Aufrufstellen; nur Logout und Passwortänderung tun es. Ein
  Socket wird nur beim Upgrade geprüft.
- **Fix:** Zentral in `server/services/websocket.ts`: periodische Re-Validierung jedes Sockets (z. B. alle 60 s Ping +
  Prüfung „Session existiert noch im Store, `authStamp` passt, Konto existiert, kein aktiver Account-Ban, Idle-/Absolut-
  Timeout nicht überschritten“), bei Fehlschlag `close(4001)`. Zusätzlich sofort `closeUserSockets(userId, "Banned"/"Deleted")`
  in `createBan` (Typ `account`), `bulkBanUsers`, Auto-Punishment `temp_ban`/`permanent_ban`, `DELETE /api/admin/users/:id`
  und `closeSessionSockets(userId, req.sessionID)` im Idle-Timeout sowie wenn `deserializeUser` eine Sitzung verwirft.

### [AUTH-4] Keine absolute Sitzungsdauer; eine gestohlene Sitzung kann das Opfer praktisch nicht beenden
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/routes/index.ts:104-120` (Cookie `maxAge` 24 h, express-session verlängert bei jeder Änderung),
  `server/auth.ts:190-206` (`lastSeen` jede Minute → Sitzung geändert → neues Cookie), `server/services/settings.ts:131`
  (Text „sessions end after 24 hours in any case“, Standard `0` = kein Idle-Timeout), `server/auth.ts:654-663` (Sperre pro Konto)
- **Code:**
  ```ts
  cookie: { ..., maxAge: 1000 * 60 * 60 * 24 } // routes/index.ts:118 – kein Anlegezeitpunkt, keine Obergrenze
  if (typeof s.lastSeen !== "number" || now - s.lastSeen > 60_000) s.lastSeen = now; // auth.ts:201
  const key = String(userId); … if (passwordFailures.isLocked(key)) return res.status(429) // auth.ts:657-662
  ```
- **Angriff:** (Angreifer mit gestohlenem Session-Cookie) Test `t4-expiry.ts`: Sitzung angelegt (`expire 09:46:17` +1 Tag),
  nach 65 s ein `GET /api/user` → neues `Set-Cookie … Expires=… 09:47:21`, DB-`expire` 09:47:22 → die Sitzung läuft bei
  einem Request pro Tag unbegrenzt. Der einzige Weg, fremde Sitzungen zu beenden, ist die Passwortänderung; der Dieb
  schickt dafür 5 falsche `currentPassword` pro Stunde (Sperre gilt pro Konto, Test `t8-profile.ts`: nach 5 Fehlversuchen
  aus wechselnden IPs bekommt auch das richtige aktuelle Passwort `429`) und blockiert so die Passwortänderung des Opfers.
- **Auswirkung:** Gestohlene Cookies (z. B. aus einem Backup der `session`-Tabelle, Malware, geteiltem Rechner) bleiben
  dauerhaft gültig; das Opfer kann sie nicht zuverlässig widerrufen. Die Einstellungsbeschreibung täuscht eine 24-h-Grenze vor.
- **Ursache:** Nur gleitende Ablaufzeit, kein Anlegezeitpunkt in der Sitzung, kein „alle Sitzungen abmelden“; die
  Fehlversuchssperre der Passwortänderung ist pro Konto statt pro Sitzung.
- **Fix:** In `startSession` `s.createdAt = Date.now()` speichern und im Idle-Middleware **und** beim WebSocket-Upgrade
  eine absolute Höchstdauer erzwingen (z. B. 7–30 Tage, Setting); Endpunkt „alle anderen Sitzungen beenden“ über einen
  Sitzungszähler am Benutzer (`users.session_version`, in `deserializeUser` wie `authStamp` geprüft) ohne
  Passwort-Fehlversuchssperre; `passwordFailures` pro `(userId, sessionID)` zählen; Setting-Text korrigieren.

### [AUTH-5] E-Mail-Verifikation und Passwort-Reset existieren nicht (tote Tokens, E-Mail-Wechsel ohne Re-Auth)
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/auth.ts:31-47,410-414,471-482` (Token erzeugt, nie eingelöst), `server/utils/email.ts:17`, `server/services/settings.ts:120`,
  `server/auth.ts:596-648` (`PATCH /api/profile` E-Mail-Änderung), `server/storage/user-storage.ts:319-365` (ungenutzte Einlöse-Funktionen)
- **Code:**
  ```ts
  if (!process.env.SENDGRID_API_KEY) { await storage.verifyUserEmail(user.id); }            // auth.ts:412-414
  const verificationLink = `${process.env.REPLIT_DOMAIN}/verify-email?token=${token}`;     // email.ts:17
  ```
- **Angriff:** Test `t5-input.ts`: `GET /api/verify-email?token=…`, `/api/auth/verify-email`, `/api/forgot-password`,
  `/api/reset-password` → alle `404 {"error":"Not found"}`; `GET /verify-email?token=abc` liefert nur die SPA
  (`text/html`). Benutzer mit `emailVerified: 1` ändert per `PATCH /api/profile {email}` ohne Passwort die Adresse →
  `200`, `emailVerified` bleibt `1`.
- **Auswirkung:** `emailVerified` sagt nichts aus (ohne SendGrid sofort 1, mit SendGrid nie einlösbar, bleibt bei
  E-Mail-Wechsel erhalten). Es gibt keine Kontowiederherstellung (vergessenes Passwort = Konto verloren; Owner nur über
  `INITIAL_OWNER_RESET_PASSWORD`). Wer eine Sitzung übernommen hat, kann die Kontakt-Adresse ohne Passwort umstellen –
  wird später ein Reset-Flow ergänzt, wird daraus eine Konto-Übernahme.
- **Ursache:** Halb implementierter Verifikationsfluss; E-Mail gilt nicht als sicherheitsrelevantes Feld.
- **Fix:** `GET/POST /api/verify-email` (Token-Hash nachschlagen, `expiresAt` prüfen, Token in derselben Transaktion
  löschen = einmalig, `emailVerified = 1`), Resend-Endpunkt mit Limit; bei E-Mail-Wechsel `currentPassword` verlangen,
  `emailVerified = 0` setzen und neu verifizieren; Passwort-Reset mit eigenem Token-Zweck (≤ 60 min, einmalig, gehasht,
  neuer `authStamp` beendet alle Sitzungen) oder die toten Teile samt Setting entfernen; `REPLIT_DOMAIN` durch eine
  konfigurierte `APP_URL` ersetzen.

### [AUTH-6] Login eines gesperrten Kontos verrät, dass das Passwort stimmt
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/auth.ts:236-268`
- **Code:**
  ```ts
  const { isValid } = await verifyPassword(password, user.password);
  if (!isValid) { …; return done(null, false, { message: "Invalid username or password" }); }
  if (await isAccountBanned(user)) { …; return done(null, false, { message: "Your account has been banned. Please contact support." }); }
  ```
- **Angriff:** (anonym) Test `t3-session.ts`: gesperrtes Konto, richtiges Passwort → `401 Your account has been banned…`,
  falsches → `401 Invalid username or password`.
- **Auswirkung:** Für gesperrte Konten wird jede Passwort-Rate-Runde zum Orakel („richtig geraten“); das gefundene
  Passwort lässt sich bei Wiederverwendung auf anderen Diensten nutzen und nach einem Unban direkt hier.
- **Ursache:** Der Ban-Hinweis wird erst nach erfolgreicher Passwortprüfung, aber anders als der Fehlerfall beantwortet.
- **Fix:** Gesperrten Konten dieselbe generische Antwort geben und den Ban-Hinweis nur Browsern zeigen, deren
  `ov_device`-Cookie sich früher erfolgreich bei diesem Konto angemeldet hat (oder per E-Mail mitteilen); Fehlversuche
  dabei weiter zählen.

### [AUTH-7] Registrierung verrät, ob eine E-Mail-Adresse ein Konto hat (Neubewertung ATK-AUTH-16)
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/auth.ts:380-383,395-396`; zusätzlich `server/auth.ts:616-625` (Profil, 5/h pro Konto)
- **Code:**
  ```ts
  const existingEmail = await storage.getUserByEmail(data.email);
  if (existingEmail) return res.status(400).send("Email already registered");
  ```
- **Angriff:** (anonym) Test `t5-input.ts`: `POST /api/register` mit fremder, vorhandener Adresse → `400 Email already registered`.
- **Auswirkung:** Prüfen, ob eine bestimmte Person (E-Mail) Mitglied ist; E-Mail-Listen für gezieltes Phishing/Stuffing
  filtern. Gebremst nur durch 5 Registrierungen/h/IP (bei mehreren IPs skalierbar, siehe AUTH-8). Die frühere Begründung
  („Benutzernamen sind über Profile ohnehin sichtbar“) trägt für **Benutzernamen**, nicht für E-Mail-Adressen, die sonst
  nirgends öffentlich sind (`server/utils/public-user.ts:6-9`). Für Benutzernamen bleibt die Annahme bestehen.
- **Ursache:** Spezifische Fehlermeldung für belegte E-Mail-Adressen.
- **Fix:** Für E-Mail-Konflikte dieselbe Antwort wie bei Erfolg (Konto „angelegt, bitte E-Mail bestätigen“) und dem
  Inhaber eine Hinweis-Mail schicken – setzt AUTH-5 voraus; bis dahin mindestens ein eigenes, globales und pro-IP
  enges Limit für diese Antwort.

### [AUTH-8] Limits nur im Prozessspeicher und nur pro IP (Neubewertung ATK-AUTH-2)
- **Schweregrad:** Low
- **Status:** Bestätigt (Neustart setzt Sperren zurück); Verdacht für Mehr-Instanz-Betrieb (nicht nachgestellt, nur eine Instanz im Test)
- **Ort:** `server/auth.ts:75-119` (`FailureCounter` als `Map`), `server/auth.ts:340-363` und `server/routes/index.ts:125-132` (express-rate-limit ohne Store = MemoryStore)
- **Code:**
  ```ts
  class FailureCounter { private readonly entries = new Map<string, { count: number; resetAt: number }>(); … }
  const strictAuthLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 5, … }); // nur keyGenerator req.ip
  ```
- **Angriff:** Test `t10-restart.ts`: Konto mit 20 Fehlversuchen gesperrt (`before restart, right password: 429`),
  Server neu gestartet → `after restart, right password: 200`. Mit mehreren Instanzen hinter einem Load Balancer
  vervielfacht sich jedes Limit mit der Instanzzahl. Registrierung: einzige Bremse sind 5/h pro IP, keine
  E-Mail-Bestätigung (AUTH-5) – mit vielen IPs unbegrenzte Wegwerfkonten. Die Annahme von ATK-AUTH-2 („X-Forwarded-For
  nur von lokalen Proxys“) bleibt im Code richtig (`server/index.ts:31-36`), deckt aber verteilte Angreifer nicht ab.
- **Auswirkung:** Kontosperren, Passwort-Fehlversuchszähler und IP-Limits verschwinden bei jedem Neustart (auch beim
  automatischen Neustart nach 10 Abstürzen/min, `server/index.ts:308-315`) und sind zwischen Instanzen nicht geteilt.
- **Ursache:** Kein gemeinsamer Store für Zähler.
- **Fix:** Einen gemeinsamen Store für alle Limiter und `FailureCounter` (PostgreSQL-Tabelle mit atomarem
  `INSERT … ON CONFLICT … DO UPDATE SET count = count + 1` oder Redis, z. B. `rate-limit-redis`); für die Registrierung
  zusätzlich ein globales Budget mit CAPTCHA ab Schwelle und Konto-Aktivierung erst nach E-Mail-Bestätigung.

---

## Geprüft und sauber

- **Passwort-Hashing:** bcrypt Cost 12 über SHA-256/Base64-Prehash (44 Byte, keine NUL, keine 72-Byte-Kürzung), Legacy-bcrypt nur ≤ 72 Byte und scrypt (mit `timingSafeEqual`) werden beim Login umgehasht – `server/utils/password-hash.ts:6-45`, `server/auth.ts:270-280`. 900-kB-Passwort: 265 ms, 401 (Test `t5-input.ts`).
- **Timing-Enumeration Login:** `burnPasswordCheck` gegen gleich teuren Dummy-Hash (`server/auth.ts:217`, `password-hash.ts:47-51`); gemessen 40 + 40 Versuche: existierend Median 256,5 ms / Mittel 258,8 ms, unbekannt Median 257,7 ms / Mittel 256,6 ms (`t2-timing.ts`) – kein messbarer Unterschied.
- **Enumeration über Meldungen/Status beim Login:** unbekannt und falsches Passwort identisch `401 Invalid username or password`; Sperre `429` auch für unbekannte Namen (`server/auth.ts:233,254,512-520`, Test `t2-timing.ts`).
- **Session-Fixation:** `req.session.regenerate` bei Login, Registrierung und Passwortänderung (`server/auth.ts:165-175,485,531,682`); Test: Session-ID wechselt, das alte anonyme Cookie ist danach `401`.
- **Cookie-Flags:** `connect.sid` `HttpOnly; SameSite=Lax`, 24 h; hinter vertrauenswürdigem Proxy mit `X-Forwarded-Proto: https` zusätzlich `Secure` (`server/routes/index.ts:111-119`, Test `t3-session.ts`). `ov_device`: 128 Bit Zufall, `HttpOnly; SameSite=Lax; Secure` bei HTTPS, 180 Tage (`server/middleware/ban-check.ts:46-49`).
- **Logout:** `req.logout` + `session.destroy` serverseitig, Sockets derselben Sitzung mit 4001 geschlossen (`server/auth.ts:558-585`); Test: Cookie-Replay nach Logout `401`, Socket `4001 Logged out`. Logout ohne CSRF-Token `403`.
- **Passwortänderung:** aktuelles Passwort nötig, andere Sitzungen über `authStamp` beendet, eigene läuft mit neuer ID weiter, alle Sockets geschlossen (`server/auth.ts:654-691`, `deserializeUser` `:304`); Test: andere Sitzung `401`, Socket `4001 Password changed`.
- **HTTP-Sitzung bei Ban/Löschung/Rollenwechsel/Freeze:** `deserializeUser` lädt den Benutzer bei jedem Request, prüft `authStamp` und Account-Ban (`server/auth.ts:294-313`); Rolle kommt immer frisch aus der DB (Test: degradierter Admin `404` auf `/api/admin/stats`); Freeze erlaubt nur GET/HEAD (`ban-check.ts:104-115`, beabsichtigt). PostgreSQL-Sitzungen werden bei der Löschung entfernt (`server/db-maintenance/account-data.ts:81-84`; Test `401`). WebSocket-Upgrade prüft dieselben Bedingungen (`server/routes/index.ts:358-368`; Test: gebannter Benutzer `401` beim Neuaufbau).
- **CSRF auf Auth-Routen:** `validateCsrf` vor `registerAuthRoutes` (`server/routes/index.ts:227-230`); Login/Registrierung/Logout ohne Token `403`, Token einer fremden Sitzung `403` (`t5-input.ts`, `t6-csrf.ts`). Der Vergleich mit `!==` (`server/auth.ts:58`) ist kein praktischer Timing-Angriffspunkt (256-Bit-Token pro Sitzung, der Angreifer kann Vergleiche mit dem Token des Opfers nicht auslösen und messen); `timingSafeEqual` wäre nur Härtung. Token wird bei Login/Registrierung/Passwortwechsel erneuert.
- **Login-Body (außer AUTH-2):** Objekte, Arrays, Zahlen, NUL, 100 000 Zeichen, JSON-Array-Body → alle `401`, kein 500 (passport-local `lookup` gibt für Objekte `null`; `isLookupValue` in `user-storage.ts:15-16`).
- **Registrierung:** `insertUserSchema` (ASCII-Name 3–30, E-Mail ≤ 254, Passwort 8–128 ohne gängige), reservierter Owner-Name auch in anderer Schreibweise (`RouteOwner` → `400`), `registration_enabled`, Wartungsmodus, Unique-Race (`server/auth.ts:365-398`, `shared/validation.ts:14-22`).
- **Owner-Bootstrap:** nur bei gesetztem Name+Passwort (≥ 12 Zeichen), übernimmt ein fremdes bestehendes Konto nur mit `INITIAL_OWNER_RESET_PASSWORD=true`, Legacy-Passwörter `testadmin`/`owner` werden zufällig ersetzt (`server/db-migrations.ts:148-244`); Umbenennung auf den reservierten Namen abgewiesen (`t8-profile.ts`: `400`).
- **Verifikations-Token (Speicherung):** 256 Bit, nur SHA-256 gespeichert, 24 h, Retention löscht abgelaufene (`server/auth.ts:31-47`, `server/db-maintenance/token-hash.ts`) – nur nie einlösbar (AUTH-5).
- **Profil-/Passwort-Routen einzeln:** anonym `GET /api/user`, `PATCH /api/profile`, `PATCH /api/profile/password` → `401`; anonymer Logout `200` (harmlos); falsches aktuelles Passwort 5× aus wechselnden IPs → `429` (`t8-profile.ts`).
- **`GET /api/csrf-token`:** legt Sitzung nur auf Abruf an (`saveUninitialized: false`), durch `apiLimiter` 1000/15 min/IP begrenzt, Sitzungen verfallen nach 24 h (`server/routes/index.ts:104-132,198-202`).
- **Client:** CSRF-Token nur im Modulspeicher, bei `403 Invalid CSRF Token` neu geholt; `queryClient.clear()` bei Login/Logout/Registrierung; keine Tokens/Passwörter in `localStorage` (`client/src/lib/queryClient.ts:11-85`, `client/src/hooks/use-auth.tsx:40-97`).
- **Logs:** Query-Parameter (also auch Passwörter aus AUTH-2) gelangen nicht in App-Logs (`server/logger/index.ts:322`, `request-logger.ts:41-50`; Suche in DB-`activity_logs` und Serverlog nach dem Testpasswort: 0 Treffer); unbekannte Login-Namen werden nur als `[unknown account]` bzw. Hash-Tag protokolliert (`server/auth.ts:122-124,219-232,514-519`).
- **Middleware-Reihenfolge:** Session/Passport → Staff-Assets → Ban-Check → Monitoring → Wartung → CSRF → Auth-Routen (`server/routes/index.ts:132-230`); IP-/Geräte-Bans gelten damit auch für Login/Registrierung; Fehlerhandler gibt nie Stacktraces aus (`server/middleware/error-handler.ts:53-58`).

## Nicht geprüft

- **SQLite-Modus** (Lead 26: Sitzungen bleiben bei Konto-Löschung): nicht nachgestellt, Testumgebung nur PostgreSQL. Aus dem Code: `deserializeUser` findet den Benutzer nicht mehr und `AUTOINCREMENT` (`server/db.ts:153`) verhindert ID-Wiederverwendung, die Restsitzung ist daher wirkungslos.
- **Docker-Netz und `TRUST_PROXY=true`** (Lead 25: ob Internet-Clients als `uniquelocal` erscheinen und so `X-Forwarded-For` wählen können, was alle IP-Limits aus AUTH-1/2/8 aushebeln würde): kein Docker in der Testumgebung.
- **Mehr-Instanz-Betrieb** (AUTH-8): nur eine Instanz verfügbar.
- **Versand der Verifikationsmail über SendGrid:** externer Dienst, kein Schlüssel; nur Code gelesen.
- **Browserverhalten der Cookies** (SameSite in echten Browsern, Cookie-Löschen zur Umgehung von Geräte-Bans): nur auf HTTP-Ebene geprüft; Geräte-Bans gehören zum Bereich Admin/Bans.
