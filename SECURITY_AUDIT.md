# Security-Audit Open-Verse / Osiris – Phase 1 (konsolidiert)

Datum: 2026-12-22 · Branch `claude/loving-mccarthy-2qremi` · Commit `48f5cd7`
(Anwendungscode identisch mit dem Phase-0-Stand `d541b54`; seitdem nur Tests und Dokumentation).

**Umfang:** die gesamte Anwendung – Express-Server (144 Routen und 9 Sonderpfade laut
[`docs/audit/ATTACK_SURFACE.md`](docs/audit/ATTACK_SURFACE.md): WebSocket, `/uploads`, statische Dateien, SPA-Fallback,
Vite-Entwicklungsmodus), Client-Senken, Konfiguration und Deployment-Dateien (`Dockerfile`, `docker-compose.yml`,
`.env.example`, `DEPLOYMENT.md`), Hilfsskripte, Abhängigkeiten und die Git-Historie.

**Methode:** sechs Bereiche wurden parallel und unabhängig geprüft – AUTH (Authentifizierung und Sitzungen),
AUTHZ-STAFF (Staff-Routen), AUTHZ-USER (alle Nicht-Staff-Routen), INPUT (Eingaben und Ausgabe-Kodierung), DATA
(Datenabfluss und Datenschutz), LOGIC-INFRA (Geschäftslogik und Infrastruktur). Jeder Endpunkt wurde einzeln mit allen
relevanten Rollen aufgerufen (anonym, Benutzer, gebannt/eingefroren/shadow-gebannt, Community-Rollen, Admin ohne Gruppe,
Admin mit genau einer Berechtigung, Owner). Getestet wurde ausschließlich gegen eigene lokale Testserver mit eigener
Datenbank (PostgreSQL 16, Server aus den TypeScript-Quellen im Produktionsmodus, `TRUST_PROXY=true`; für zwei Punkte
zusätzlich kurz im SQLite-Modus), nie gegen fremde Systeme. Die Einzelberichte liegen unter
[`docs/audit/phase1/`](docs/audit/phase1/) (Anleitung: [`BRIEF.md`](docs/audit/phase1/BRIEF.md)).

- **Bestätigt** = der Angriff wurde lokal nachgestellt und das Ergebnis beobachtet.
- **Verdacht** = aus Code, Konfiguration oder Advisory abgeleitet, aber nicht nachgestellt (Grund steht im Finding).

**Konsolidierung:** Die sechs Berichte enthalten 65 Findings. Gleiche Ursachen mit gleichem Fix, die mehrere Bereiche
unabhängig gefunden haben, sind zusammengeführt (alle Angriffsvarianten und Fundstellen bleiben erhalten); bei
unterschiedlicher Quell-Bewertung gilt die höhere, mit Begründung. Verwandte Findings mit anderer Ursache oder anderem
Fix bleiben getrennt und verweisen aufeinander. Ergebnis: **49 Findings**. Jede Fundstelle (`Datei:Zeile`) und jeder
Code-Ausschnitt wurde am aktuellen Commit gegengeprüft. Secrets werden nirgends im Klartext genannt.

Schweregrade (aus dem Brief): Critical = Übernahme/Ausführung/Absturz durch Anonyme; High = Konto-Übernahme,
Rechteausweitung, fremde private Daten, gespeichertes XSS; Medium = begrenzte Lecks/IDOR/DoS durch angemeldete Nutzer;
Low = Härtung.

## Zusammenfassung

| Schweregrad | Bestätigt | Verdacht | Summe |
|---|---:|---:|---:|
| Critical | 0 | 0 | 0 |
| High | 2 | 0 | 2 |
| Medium | 16 | 2 | 18 |
| Low | 24 | 5 | 29 |
| **Summe** | **42** | **7** | **49** |

Vier Findings sind nur teilweise bestätigt (SEC-003, SEC-006, SEC-009, SEC-025); sie zählen oben als „Bestätigt“, der
unbestätigte Teil steht jeweils im Feld „Status“.

## Index

| ID | Schweregrad | Status | Titel | Quelle |
|---|---|---|---|---|
| SEC-001 | High | Bestätigt | Fehl-Logins Dritter treffen das Zielkonto: Anonyme frieren jedes Konto (auch Owner) ein und sperren den Login; Admin mit nur `auto_punishment` macht daraus einen Owner-Ban | AUTH-1, AUTHZ-STAFF-2, LOGIC-INFRA-1, LOGIC-INFRA-3 |
| SEC-002 | High | Bestätigt | Keine Konto-Hierarchie: Admin mit nur `users` bzw. `security` sperrt, friert ein, ändert und löscht höherrangige Admins, hebt Owner-Sperren und eigene Sanktionen auf | AUTHZ-STAFF-1, AUTHZ-STAFF-9 |
| SEC-003 | Medium | Bestätigt (Teil externe IPv6-Clients: Verdacht) | `TRUST_PROXY=true` + Port 5000 auf allen Interfaces: Clients über docker-proxy/privates Netz wählen `req.ip` selbst | LOGIC-INFRA-2 |
| SEC-004 | Medium | Bestätigt | Konto-Limit beim Login umgehbar: Zugangsdaten im Query-String und Unicode-Varianten des Namens | AUTH-2 |
| SEC-005 | Medium | Bestätigt | Admin-Einstellungen ohne Wertprüfung und ohne Owner-Vorbehalt: Admin mit `settings` sperrt Owner aus und löscht den Audit-Trail | AUTHZ-STAFF-3, INPUT-3 |
| SEC-006 | Medium | Bestätigt (Teil Sicht auf Shadow-Inhalte: Verdacht) | Admin-Rolle ohne jedes Gruppenrecht löscht fremde Inhalte, übernimmt Communities und liest private Communities | AUTHZ-USER-3, AUTHZ-STAFF-7, DATA-11 |
| SEC-007 | Medium | Bestätigt | Bildverarbeitung ohne wirksame Arbeitsgrenze: ein Konto legt den Server ~45 s lahm (animierte GIFs) | INPUT-1 |
| SEC-008 | Medium | Bestätigt | Multipart-Routen ohne Feldlimits: ein Request belegt beliebig viel Speicher | INPUT-2, LOGIC-INFRA-6 |
| SEC-009 | Medium | Bestätigt (Teil Vorhersagbarkeit der Dateinamen: Verdacht) | Hochgeladene Dateien ohne Zugriffskontrolle, öffentlich cachebar und nie gelöscht | AUTHZ-USER-2, DATA-2 |
| SEC-010 | Medium | Bestätigt | Benachrichtigungen tragen Inhalte privater Communities zu Nicht-Mitgliedern (Erwähnte, gekickte/gebannte Autoren) – per API und WebSocket | AUTHZ-USER-5, DATA-3, INPUT-4, LOGIC-INFRA-9 (Teil a) |
| SEC-011 | Medium | Bestätigt | „Privates Konto“ verbirgt Beiträge und Kommentare nur auf der Profilseite | DATA-1 |
| SEC-012 | Medium | Bestätigt | Admin-IP-Allowlist deckt nur `/api/admin` ab und lässt bei Fehlern durch | AUTHZ-STAFF-4 |
| SEC-013 | Medium | Bestätigt | Report-Auflösung löscht Inhalte von Owners (Owner-Schutz fehlt nur hier) | AUTHZ-STAFF-6 |
| SEC-014 | Medium | Bestätigt | Ticket-Staff schreibt Antworten des Owners und der Ticket-Ersteller um oder löscht sie | AUTHZ-STAFF-5 |
| SEC-015 | Medium | Bestätigt | Community-Moderatoren erledigen Plattform-Meldungen – auch über eigene Inhalte – und entziehen sie dem Staff | AUTHZ-USER-1 |
| SEC-016 | Medium | Bestätigt | Benutzer werden ohne Zustimmung als Mitglied oder Moderator eingetragen | AUTHZ-USER-4 |
| SEC-017 | Medium | Bestätigt | Videos nur an 4–8 Bytes erkannt und byteweise gespeichert: GPS-Metadaten öffentlich, beliebige Dateien ablegbar | DATA-4, INPUT-6 |
| SEC-018 | Medium | Bestätigt | SQLite-Modus: Shadow-Bans wirken nicht | DATA-5 |
| SEC-019 | Medium | Verdacht | `ws` 8.22.0 mit Pong-Speicher-DoS (GHSA-37g9-w4hg-h9qr) für jeden eingeloggten Nutzer erreichbar | LOGIC-INFRA-4 |
| SEC-020 | Medium | Verdacht | Stress-Tests im Produktionsprozess: Admin mit `stress_test` bringt den Dienst zum Absturz | LOGIC-INFRA-5 |
| SEC-021 | Low | Bestätigt | Admin mit `security` sperrt per IP-Ban auch Owner aus | AUTHZ-STAFF-8 |
| SEC-022 | Low | Bestätigt | WebSockets bleiben nach Account-Ban, Konto-Löschung, Idle-Timeout offen; IP-Ban und Freeze gelten beim Upgrade nicht | AUTH-3, LOGIC-INFRA-10 |
| SEC-023 | Low | Bestätigt | Keine absolute Sitzungsdauer; eine gestohlene Sitzung kann das Opfer praktisch nicht beenden | AUTH-4 |
| SEC-024 | Low | Bestätigt | Admin-Logs: CSV-Export ohne Schwärzung; Volltext gelöschter und privater Inhalte im Log | DATA-10 |
| SEC-025 | Low | Bestätigt (Teil Mehr-Instanz-Betrieb: Verdacht) | Limits und Fehlerzähler nur im Prozessspeicher und nur pro IP | AUTH-8 |
| SEC-026 | Low | Bestätigt | E-Mail-Verifikation und Passwort-Reset existieren nicht (tote Tokens, E-Mail-Wechsel ohne Re-Auth) | AUTH-5 |
| SEC-027 | Low | Bestätigt | Lücken im Shadow-Ban: versteckte Inhalte über Neben-Routen, Community-Aktionen wirksam, Ban für Betroffene und Dritte erkennbar | AUTHZ-USER-7, DATA-9 |
| SEC-028 | Low | Bestätigt | Gelöschte Inhalte bleiben in Benachrichtigungs-Vorschauen; „Löschen“ von Benachrichtigungen archiviert nur | DATA-7 |
| SEC-029 | Low | Bestätigt | Kontolöschung: personenbezogene Log-Zeilen überleben (Warteschlangen-Race, Namen in Beschreibungen) | DATA-6 |
| SEC-030 | Low | Bestätigt | Profilbild-Felder akzeptieren jede Datei unter `/uploads/` (fremde, private, Videos, nicht existierende); Admin-Felder Freitext | AUTHZ-USER-6, INPUT-7 |
| SEC-031 | Low | Bestätigt | Community-Moderatoren heben Bans des Community-Owners auf | AUTHZ-USER-9 |
| SEC-032 | Low | Bestätigt | Karma-Farming über Selbst-Likes; Löschen nimmt Karma nicht zurück | LOGIC-INFRA-7 |
| SEC-033 | Low | Bestätigt | Keine Inhalts-Limits pro Konto für Kommentare, Nachrichten, Tickets, Follows | LOGIC-INFRA-16 |
| SEC-034 | Low | Bestätigt | Unbegrenzte Anzahl Erwähnungen: tausende DB-Abfragen und Massenbenachrichtigung pro Beitrag | INPUT-5, LOGIC-INFRA-9 (Teil b) |
| SEC-035 | Low | Bestätigt | Race Conditions ohne Unique-Index oder Sperre (Follows, Beitrittsanfragen, Ticket-Status, Bans) | LOGIC-INFRA-8 |
| SEC-036 | Low | Bestätigt | Login eines gesperrten Kontos verrät, dass das Passwort stimmt | AUTH-6 |
| SEC-037 | Low | Bestätigt | Registrierung verrät, ob eine E-Mail-Adresse ein Konto hat | AUTH-7 |
| SEC-038 | Low | Bestätigt | Name, Beschreibung, Bild und Gründer privater Communities für jeden abrufbar | AUTHZ-USER-8 |
| SEC-039 | Low | Bestätigt | Speicherfristen: Retention deckt viele personenbezogene Tabellen und Dateien nicht ab | DATA-12 |
| SEC-040 | Low | Bestätigt | SQLite-Modus: Sitzungen gelöschter Konten bleiben; Löschung ohne Transaktion meldet 500 | DATA-8 |
| SEC-041 | Low | Bestätigt | Ohne `NODE_ENV` Stacktraces mit absoluten Pfaden | LOGIC-INFRA-11 |
| SEC-042 | Low | Bestätigt | Kein HSTS in App und Beispiel-Proxy-Konfiguration | LOGIC-INFRA-13 |
| SEC-043 | Low | Bestätigt | Benutzernamen kollidieren mit festen Pfaden unter `/api/users/…` | AUTHZ-USER-10 |
| SEC-044 | Low | Bestätigt | Eingecheckte Upload-Datei trotz `.gitignore` | LOGIC-INFRA-19 |
| SEC-045 | Low | Verdacht | Ban-Check „fail-open“ und DB-Abfrage für jede statische Datei | LOGIC-INFRA-15 |
| SEC-046 | Low | Verdacht | Auto-Punishment halb verdrahtet (`ip_ban`/`hardware_ban` wirkungslos, aber als Erfolg gebucht) | LOGIC-INFRA-12 |
| SEC-047 | Low | Verdacht | Docker-Härtung: Node 20 (EOL), Compiler im Laufzeit-Image, beschreibbarer App-Code, Compose ohne Härtung | LOGIC-INFRA-14 |
| SEC-048 | Low | Verdacht | Hilfsskripte: Secret-Präfixe in `debug-env.ts`, fester Dev-`SESSION_SECRET`, feste Testpasswörter | LOGIC-INFRA-17 |
| SEC-049 | Low | Verdacht | Vite-Dev-Server im Entwicklungsmodus netzweit erreichbar (bekannte Advisories) | LOGIC-INFRA-18 |

---

## Findings

### [SEC-001] Fehl-Logins Dritter treffen das Zielkonto: Anonyme frieren jedes Konto (auch Owner) ein und sperren den Login; Admin mit nur `auto_punishment` macht daraus einen Owner-Ban
- **Schweregrad:** High – AUTH-1, LOGIC-INFRA-1 und LOGIC-INFRA-3 bewerten Medium; übernommen wird High aus AUTHZ-STAFF-2, weil dieselbe Kette mit einer Regel, die ein Admin mit nur `auto_punishment` anlegen darf, zum dauerhaften Account-Ban von Ownern führt (Rechteausweitung), nicht nur zu einem einstündigen Einfrieren.
- **Status:** Bestätigt
- **Quelle:** AUTH-1, AUTHZ-STAFF-2, LOGIC-INFRA-1, LOGIC-INFRA-3
- **Ort:**
  - Zuordnung des Fehlversuchs zum Opfer: `server/auth.ts:238-253` (Activity-Log mit `userId` des Zielkontos)
  - Brute-Force-Anomalie auf das Zielkonto: `server/services/anomaly-detector.ts:17-58`
  - Dedup nicht atomar: `server/services/anomaly-detector.ts:284-340` (SELECT `:296`, INSERT `:310`, Aufruf der Engine `:331-337`)
  - Erkennung pro Batch parallel: `server/services/activity-logger.ts:120-122`
  - Engine ohne Rollenprüfung, Dry-Run-Standard, Cooldown/Eskalation nicht atomar: `server/services/auto-punishment-engine.ts:21`, `:24-48`, `:76-88`, `:91-105`, `:108-121`, `:160-200`
  - Standardregel „Brute Force → Account einfrieren“: `server/services/auto-punishment-defaults.ts:10-23`
  - Regeln anlegen/ändern nur mit `auto_punishment`: `server/routes/admin.ts:828-842`, `:844`; erlaubte Aktionen `shared/schema.ts:613`
  - Freeze-Wirkung: `server/middleware/ban-check.ts:104-115`
  - Login-Sperre pro Konto: `server/auth.ts:113-114`, `:511-527`
  - Deployment-Standard: `docker-compose.yml:99`, `.env.example:95` (beide `true`), Code-Standard scharf
- **Code:**
  ```ts
  // auth.ts:245-246 – falsches Passwort wird dem OPFER zugeordnet
  activityLogger.log({ userId: user.id, action: 'auth.login_failed', ... status: 'failure', req });
  // anomaly-detector.ts:38-49 – Fehlversuche zählen pro Zielkonto (userId des angegriffenen Kontos) oder IP
  or(entry.userId ? eq(activityLogs.userId, entry.userId) : sql`1=0`, eq(activityLogs.ipAddress, ip)), ...
  if (countVal >= penaltyThreshold) await this.createAnomaly({ userId: entry.userId, type: 'brute_force_login', severity: countVal >= baseThreshold ? 'critical' : 'high', ... })
  // anomaly-detector.ts:296-310 – "5 min dedup": SELECT … dann INSERT, ohne Sperre/Unique-Index
  const [existing] = await tx.select()...where(... eq(anomalyEvents.status, 'open'), gte(createdAt, now-5min))
  if (existing) { ...; return; }
  const [inserted] = await tx.insert(anomalyEvents).values({...})
  // activity-logger.ts:120-121 – Erkennung für jeden Eintrag des Batches parallel
  for (const entry of recordsToInsert) { this.runAnomalyDetection(entry).catch(...) }
  // auto-punishment-engine.ts:21 – Standard: strafend, solange die Variable nicht exakt "true" ist
  private readonly DRY_RUN = process.env.AUTO_PUNISHMENT_DRY_RUN === 'true';
  // auto-punishment-engine.ts:24-28 – einzige Ausnahme ist eine Env-Whitelist, keine Rollenprüfung
  async evaluate(anomaly) { if (!anomaly.userId) return; if (this.WHITELIST.includes(anomaly.userId)) { ... return; } ...
  // :166 shadow_ban ohne Reifeprüfung; :184-185 temp_ban/permanent_ban für jedes Konto
  case 'shadow_ban': const [shadowBan] = await db.insert(bans).values({ banType: 'shadow', userId: anomaly.userId, ...
  // auth.ts:114 / :513 – harte Sperre pro Kontoname: auch das richtige Passwort wird abgewiesen
  const loginFailures = new FailureCounter(20, 15 * 60 * 1000);
  if (key && loginFailures.isLocked(key)) { ...; return res.status(429).send("Too many login attempts, please try again later"); }
  ```
- **Angriff:**
  1. **Einfrieren (anonym, eine IP, ohne Admin):** 10× `POST /api/login` mit dem (über Profile öffentlichen) Benutzernamen
     des Opfers und falschem Passwort in < 1 s. Der Activity-Logger schreibt die 10 Zeilen in einem Batch und startet die
     Anomalie-Prüfung für alle 10 parallel; jede sieht 10 Fehlversuche, der „Dedup“ greift wegen der Wettlaufsituation
     nicht → 3–4 Anomalien gleichzeitig (`anomaly_events: 3 × brute_force_login/critical, alle innerhalb 2 ms`); auch der
     Cooldown ist ein Race (`auto_punishment_executions: 3 × "Brute Force → Account einfrieren" freeze success=1`). Damit ist
     `escalateAfterCount: 3` sofort erfüllt und das **Opfer** für 1 h eingefroren (`is_frozen=1`, `frozen_until=+1h`).
     - Owner als Opfer: Login mit richtigem Passwort `200`, danach `POST /api/posts` → `403 ACCOUNT_FROZEN`,
       `PATCH /api/admin/settings/1`, `POST /api/admin/settings/clear-cache` und `PATCH /api/admin/users/1 {isFrozen:0}` →
       jeweils `403 ACCOUNT_FROZEN` – der Owner kann sich nicht selbst entsperren (AUTH `t9-ownerfreeze.ts`,
       AUTHZ-STAFF `s6b-anon-freeze.ts`, LOGIC-INFRA `bf-freeze.mts`).
     - Normales Konto (`t7-autofreeze.ts`): nach 10 Fehlversuchen `is_frozen=1`, 3× `freeze` ausgeführt, `POST /api/posts` → `403 ACCOUNT_FROZEN`.
     - Voraussetzungen: Konto ≥ 24 h alt (im Test per `created_at` zurückdatiert – entspricht jedem bestehenden Konto) und
       `AUTO_PUNISHMENT_DRY_RUN` ≠ `true`. Scharf ist das bei jeder Installation ohne diese Variable (manueller Start mit
       eigener `.env`, systemd/PM2 aus `DEPLOYMENT.md` ohne kopierte `.env.example`) und bei jedem, der Auto-Punishment wie
       vorgesehen einschaltet (`false`). Nach Ablauf des Cooldowns (2 h) wiederholbar.
  2. **Owner dauerhaft bannen (Admin mit nur `auto_punishment`):** `POST /api/admin/auto-punishments/rules`
     `{anomalyType:"brute_force_login", severityThreshold:"high", action:"permanent_ban", escalateAfterCount:1, cooldownHours:0, actionReason:"…"}` → 200.
     Dann anonym (je Versuch eigene Adresse) 10 falsche Logins für den Owner-Namen: nach ~8 s 4 Account-Bans
     `created_by_type=auto_punishment` auf dem Owner, laufende Owner-Sitzung `401`, Neuanmeldung `401 „Your account has been
     banned“` (`s6-autopunish-owner.ts ban`). Mit `action:"shadow_ban"` klappt es auch bei frisch angelegten Owner-Konten
     (keine Reifeprüfung): Owner `is_shadow_banned=1` (`s6-autopunish-owner.ts shadow`).
  3. **Login-Sperre (anonym, eine IP):** 20 falsche Passwörter (genau das `authLimiter`-Budget einer IP) → das Opfer bekommt
     auch mit richtigem Passwort von einer anderen IP `429`, auch in anderer Groß-/Kleinschreibung (`t1-lockout.ts`:
     `20 wrong logins (one IP): 401×20`, danach `victim right password from other IP -> 429`; `lockout.mts`). Sperrfenster und
     IP-Fenster sind je 15 min → alle 15 min 20 Requests halten das Konto dauerhaft gesperrt.
- **Auswirkung:** Jeder Anonyme kann gezielt Owner, Admins oder beliebige Nutzer für 1 h schreibunfähig machen (keine
  Moderation, keine Sperren, keine Einstellungen, kein Entsperren) und neue Logins des Opfers dauerhaft verhindern
  (bestehende Sitzungen laufen weiter) – mit ~10–20 Requests pro Opfer und ohne Login-Wissen. Ein Admin mit dem Nebenrecht
  `auto_punishment` macht eine frei auslösbare Anomalie zum Sperr-Knopf gegen beliebige Konten, auch Owner – mehr, als
  selbst ein Admin mit `users`/`security` darf. Kombiniert mit SEC-003 (beliebige IPs) ohne Aufwand.
- **Ursache:** Fehlgeschlagene Logins werden dem **angegriffenen** Konto zugerechnet, obwohl der Angreifer es frei wählt;
  Strafe und Sperre treffen das Opfer statt die Quelle. Die Engine kennt keine Rollen (kein Owner-/Staff-Schutz, keine
  Hierarchie), Strafen sind im Code standardmäßig scharf, und Regeln mit Sperr-Aktionen darf jeder `auto_punishment`-Admin
  anlegen. Dedup (`createAnomaly`) und Cooldown (`evaluateRule`) sind Prüfen-dann-Schreiben ohne Sperre, und die Erkennung
  läuft für einen Batch parallel. Die Login-Sperre ist eine harte Sperre pro Kontoname ohne Unterscheidung bekannter Geräte.
- **Fix:**
  - Fehl-Logins dürfen nie Strafen gegen das Zielkonto auslösen: `brute_force_login` nur der Quelle (IP/Gerät) zuordnen,
    die Regel „Brute Force → Account einfrieren“ (`auto-punishment-defaults.ts:10-23`) streichen; allgemein Anomalien, die
    ein Dritter auslösen kann, nur melden.
  - In `AutoPunishmentEngine.evaluate`/`executeAction` Staff-Konten (Rolle `admin`/`owner`) nie automatisch bestrafen,
    sondern nur als Anomalie melden (gleiche Regel wie `canActOnAccount` aus SEC-002).
  - Regeln mit `freeze`, `temp_ban`, `permanent_ban`, `shadow_ban` nur anlegen/ändern lassen, wenn der Aufrufer `users`
    bzw. `security` ebenfalls hält oder Owner ist (`admin.ts:828`, `:844`).
  - `DRY_RUN` im Code standardmäßig an (`process.env.AUTO_PUNISHMENT_DRY_RUN !== 'false'`).
  - Dedup und Cooldown atomar: partieller Unique-Index auf offene Anomalien je `(user_id, anomaly_type)` +
    `INSERT … ON CONFLICT DO NOTHING` bzw. `pg_advisory_xact_lock(<ns>, userId)` in `createAnomaly` und `evaluateRule`
    (wie in `content-storage.ts:37`); Erkennung pro Batch sequenziell.
  - Login-Sperre: statt harter Kontosperre Zähler pro (Konto, IP) bzw. (Konto, Gerätecookie) plus progressive
    Verzögerung/CAPTCHA pro Konto; Browser mit einem `ov_device`-Cookie, das sich schon erfolgreich bei diesem Konto
    angemeldet hat, von der Kontosperre ausnehmen. Schlüsselbildung zusammen mit SEC-004 umstellen.

### [SEC-002] Keine Konto-Hierarchie: Admin mit nur `users` bzw. `security` sperrt, friert ein, ändert und löscht höherrangige Admins, hebt Owner-Sperren und eigene Sanktionen auf
- **Schweregrad:** High – AUTHZ-STAFF-9 (Low) ist ein Teilfall derselben fehlenden Hierarchie-/Selbstschutzprüfung; maßgeblich ist AUTHZ-STAFF-1 (High).
- **Status:** Bestätigt
- **Quelle:** AUTHZ-STAFF-1, AUTHZ-STAFF-9
- **Ort:** `server/routes/admin.ts:201-258` (PATCH, Schutz nur `:223`), `:304-317` (DELETE, `:312`), `:686-695` (`createBan`,
  genutzt von `POST /api/admin/bans` `:675` und `POST /api/admin/users/:id/ban` `:767`), `:736` (`PATCH /bans/:id/revoke`),
  `:778-792` (unban), `:588-601` (bulk); `server/services/bulk-action-service.ts:56-100` (Bulk-Ban, `:66-71`), `:116-127`
  (Bulk-Unban); Vergleich Gruppen-Prinzip: `server/utils/permissions.ts:68-73`, `server/routes/admin-groups.ts:176-195`
- **Code:**
  ```ts
  // admin.ts:223 – einziger Schutz beim Ändern: Owner
  if (target.role === "owner" && !callerIsOwner) { return forbidden(res, "Only owners can change owner accounts", "OWNER_PROTECTED"); }
  // admin.ts:312 – DELETE: nur Owner und man selbst geschützt
  if (targetUser.role === "owner") { return res.status(403)... }
  // admin.ts:693-694 – createBan
  if (target.id === caller.id) return forbidden(res, "You cannot ban yourself", "SELF_BAN");
  if (target.role === "owner") return forbidden(res, "Owners cannot be banned", "OWNER_PROTECTED");
  // bulk-action-service.ts:71 – Bulk-Ban schützt nur Owner
  if (user.role === "owner") { fail(userId, "owners cannot be banned"); continue; }
  // bulk-action-service.ts:118-124 – Bulk-Unban: keine Prüfung, auch nicht auf user.id === performedBy.id
  for (const userId of params.userIds) { ... const revoked = await db.update(bans).set({ isActive: 0, revokedBy: params.performedBy.id, ... })
  ```
- **Angriff:** Angreifer = Admin, dessen Gruppe nur `users` enthält; Opfer = Admins mit allen 12 Rechten (`s1-users-vs-admins.ts`):
  1. `PATCH /api/admin/users/<opfer>` `{isFrozen:1}` → 200; das Opfer bekommt bei jeder schreibenden Anfrage `403 ACCOUNT_FROZEN`
     (ohne `frozenUntil` dauerhaft) und kann sich nicht selbst entsperren.
  2. `POST /api/admin/users/<opfer>/ban` → 200; Sitzung des Opfers sofort ungültig (401), Neuanmeldung „Your account has been banned“.
  3. `POST /api/admin/bulk/users` `{user_ids:[<opfer>],action:"ban"}` → `{"success":1}`, Opfer 401.
  4. `PATCH …` `{isShadowBanned:1, username:"renamed_…", email:"attacker_…@evil.test", karma:-1000, verified:0}` → 200, alles übernommen.
  5. `DELETE /api/admin/users/<opfer>` → 200, Konto samt Daten gelöscht.
  6. Owner sperrt einen Admin (`POST /users/<rogue>/ban`), der `users`-Admin hebt die Sperre wieder auf
     (`POST /users/<rogue>/unban` → `revoked:1`), der gesperrte Admin meldet sich erfolgreich an (200).
  7. Nur `security`: `POST /api/admin/bans {ban_type:"account", user_id:<admin mit mehr Rechten>}` → 200, Opfer 401 (`s7-settings-allowlist.ts`).
  8. Selbst-Aufhebung (`s3-self-escalation.ts`): Owner shadow-bannt einen Admin mit `users` (`bulk/users action:"shadow"`);
     der Admin sendet `POST /api/admin/bulk/users {user_ids:[<eigene id>], action:"unban"}` → `{"success":1}`; danach
     `isShadowBanned=0`, keine aktive Sperre mehr.
  Gegenprobe Owner als Ziel: `403 OWNER_PROTECTED` bzw. Bulk „owners cannot be banned“ – nur Owner sind geschützt.
- **Auswirkung:** Ein Admin mit einem einzigen Recht entfernt jeden anderen Admin (auch mit allen Rechten) dauerhaft aus dem
  System, sperrt ihn aus, benennt ihn um, ändert seine E-Mail, macht Owner-Entscheidungen (Sperre eines Admins) rückgängig und
  hebt Sanktionen gegen sich selbst auf. Die Rechte-Hierarchie, die für Gruppen gilt (`holdsAll`), gilt für Konten nicht.
- **Ursache:** Es gibt keine zentrale Regel „wer darf auf welches Konto wirken“. Jede Route prüft nur `role === "owner"`
  (und teils sich selbst bei Sperren: `SELF_BAN`); das Gruppen-Prinzip „nie mehr als man selbst hat“ wird bei
  Konto-Aktionen nicht angewandt, und es gibt keinen Selbstschutz für Aufheben/Ändern eigener Sanktionsfelder.
- **Fix:** Eine Funktion in `server/utils/permissions.ts`, z. B. `canActOnAccount(caller, target)`: Owner dürfen alles
  (außer eigene Sperre); Nicht-Owner nie auf Owner, nie auf sich selbst (Sanktionen setzen **und** aufheben, `isShadowBanned`/
  `isFrozen`/`frozenUntil`/`karma` am eigenen Konto), und auf Admins nur, wenn `holdsAll(caller, permissionsOf(target))` gilt
  (oder: Admin-Konten nur durch Owner). Aufrufen in **allen** Vorkommen: `PATCH /api/admin/users/:id` (`admin.ts:201`),
  `DELETE /api/admin/users/:id` (`:304`), `createBan` (`:686`, deckt `POST /bans` und `POST /users/:id/ban`),
  `POST /users/:id/unban` (`:778`), `PATCH /bans/:id/revoke` (`:736`, für Bans mit `userId`), `bulkBanUsers`/`bulkUnbanUsers`
  (`bulk-action-service.ts:56`, `:116`). Zusätzlich Sperren, die ein Owner gesetzt hat (`createdBy` = Owner), nur durch Owner
  aufheben. Dieselbe Funktion nutzen SEC-001 (Auto-Punishment), SEC-006/SEC-013 (Inhalte) und SEC-014 (Ticket-Kommentare).

### [SEC-003] `TRUST_PROXY=true` + Port 5000 auf allen Interfaces: Clients über docker-proxy/privates Netz wählen `req.ip` selbst
- **Schweregrad:** Medium
- **Status:** Bestätigt (Teil externe IPv6-Clients über den docker-proxy: Verdacht – Testhost ohne IPv6)
- **Quelle:** LOGIC-INFRA-2
- **Ort:** `server/index.ts:31-36`, `docker-compose.yml:90`, `:107-108`, `.env.example:60-70`, `DEPLOYMENT.md:270`
- **Code:**
  ```ts
  if (trustProxy === "true") app.set("trust proxy", "loopback, linklocal, uniquelocal");   // server/index.ts:33
  ```
  ```yaml
  TRUST_PROXY: ${TRUST_PROXY:-true}     # docker-compose.yml:90
  ports:
    - "5000:5000"                       # docker-compose.yml:107-108
  ```
- **Angriff:** Benutzer oder Anonymer, dessen Verbindung über eine vertraute Adresse ankommt (IPv6 auf Dual-Stack-Host,
  Docker Desktop, rootless Docker, gleiches LAN/VPC: 10/8, 172.16/12, 192.168/16, fc00::/7), setzt pro Request einen anderen
  `X-Forwarded-For`. Nachstellung (a) Docker 29 (`docker run -p 5900:5000`, gleiche `trust proxy`-Einstellung, `echo/echo.cjs`):
  ```
  über 127.0.0.1:5900 (docker-proxy):  {"socket":"172.17.0.1","ip":"6.6.6.6","xff":"6.6.6.6"}   ← gefälschte IP übernommen
  über Host-IP 192.0.2.2:5900 (iptables-DNAT): {"socket":"192.0.2.2","ip":"192.0.2.2"}           ← XFF ignoriert
  ```
  Alles, was über den docker-proxy ankommt, hat die Bridge-Gateway-Adresse 172.x.0.1 (uniquelocal = vertraut); laut
  Docker-Dokumentation gilt das auch für IPv6-Clients, die der docker-proxy auf das IPv4-only-Compose-Netz umsetzt (nicht
  nachgestellt). (b) Folgen gegen den echten Server von einer vertrauten Adresse (`xff.mts`):
  ```
  IP-Ban 203.0.113.50 → GET /api/posts mit XFF 203.0.113.50: 403; nur XFF geändert (…51): 200
  admin_ip_allowlist=10.9.9.9 → Owner-Session von 198.18.200.1: 403; dieselbe Session mit XFF 10.9.9.9: 200
  ```
- **Auswirkung:** IP-Bans und `admin_ip_allowlist` umgehen (mit gestohlener Admin-Session), alle Per-IP-Limits aushebeln
  (`authLimiter`, `strictAuthLimiter` → Massenregistrierung, `passwordChangeLimiter`, `apiLimiter`, `aiLimiter`,
  Admin-Limiter; verstärkt SEC-001, SEC-004, SEC-025, SEC-033), fremde IPs in `activity_logs`/`access.log` schreiben.
  `X-Forwarded-Proto` ist ebenso fälschbar (`req.secure`). Die Aussage in `.env.example:62` („Clients … cannot fake their
  address“) stimmt nur für IPv4 über iptables-DNAT; `DEPLOYMENT.md:270` nennt das Problem selbst, die Compose-Datei
  veröffentlicht den Port trotzdem auf allen Interfaces. Hinter dem Nginx-Beispiel aus `DEPLOYMENT.md` besteht das
  Problem nicht (siehe „Geprüft und sauber“), nur beim Direktzugriff.
- **Ursache:** Vertrauen nach Adressklasse statt nach konkretem Proxy, kombiniert mit einem auf allen Interfaces veröffentlichten Port.
- **Fix:** In `docker-compose.yml` `"127.0.0.1:5000:5000"` (Proxy auf dem Host) bzw. Port gar nicht veröffentlichen und den
  Proxy ins Compose-Netz stellen; `TRUST_PROXY=true` durch die konkrete Proxy-Adresse/Hop-Zahl ersetzen (z. B.
  Proxy-Container-IP oder `1`) und den Standard in Compose auf `false` setzen, bis ein Proxy konfiguriert ist. Die
  Admin-Allowlist zusätzlich an `req.socket.remoteAddress` bzw. den Proxy koppeln (siehe SEC-012). `.env.example`-Text korrigieren.

### [SEC-004] Konto-Limit beim Login umgehbar: Zugangsdaten im Query-String und Unicode-Varianten des Namens
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Quelle:** AUTH-2
- **Ort:** `server/auth.ts:126-127`, `:511-527`; `node_modules/passport-local/lib/strategy.js:71-72`; `server/storage/user-storage.ts:72-77`; ungenutztes `loginSchema` `shared/validation.ts:103`
- **Code:**
  ```ts
  // auth.ts:126-127 – Sperrschlüssel nur aus dem Body, JS-Kleinschreibung
  const accountKey = (username: unknown) => typeof username === "string" && username.trim() ? username.trim().toLowerCase().slice(0, 64) : undefined;
  // auth.ts:512-513 / 526
  const key = accountKey(req.body?.username); if (key && loginFailures.isLocked(key)) …   if (key) loginFailures.fail(key);
  // passport-local strategy.js:71 – Fallback auf req.query
  var username = lookup(req.body, this._usernameField) || lookup(req.query, this._usernameField);
  // user-storage.ts:75 – Datenbank-Kleinschreibung (libc/ICU)
  .where(sql`lower(${users.username}) = lower(${username})`)
  ```
- **Angriff:** (anonym, mehrere IPs – genau der Fall, für den der Kontozähler laut Kommentar `auth.ts:71-74` existiert)
  1. `POST /api/login?username=<opfer>&password=<rate>` mit Body `{}` (CSRF-Token der eigenen Sitzung). Der Body hat keinen
     Namen → `key` ist `undefined` → kein Sperr-Check, kein Zähler; passport-local nimmt die Daten aus dem Query.
     `t1-lockout.ts`: 60 falsche Versuche aus 3 IPs → `{"401":60}`, nie `429`; Kontrolle mit Body → `{"401":20,"429":40}`.
     Selbst ein bereits gesperrtes Konto meldet sich über den Query-String an (`locked account, creds in query string -> 200`).
  2. Ohne Query: Jedes `i` im Namen kann durch `İ` (U+0130) ersetzt werden. PostgreSQL `lower()` (glibc, `C.UTF-8`/`en_US.UTF-8`)
     faltet es zu `i` und findet das Konto, JS `toLowerCase()` ergibt `i̇` → eigener Zähler. 20 Fehlversuche mit `victim4_…`,
     danach 20 weitere mit `v\u0130ctim4_…` → alle `401` statt `429` (40 Versuche gegen ein Konto). Pro `i` verdoppelt sich
     die Zahl der Varianten.
- **Auswirkung:** Die Kontogrenze (20 / 15 min) fällt weg; es bleibt nur das IP-Limit (20 / 15 min / IP). Verteiltes
  Passwort-Raten und Credential Stuffing gegen einzelne Konten (auch Owner) ist unbegrenzt skalierbar (mit SEC-003 auch von
  einer Maschine). Passwörter im Query-String landen in Logs vorgeschalteter Proxys (die App selbst loggt keine
  Query-Parameter, `server/logger/index.ts:322`).
- **Ursache:** Der Login-Body wird nicht validiert (`loginSchema` ungenutzt); der Sperrschlüssel wird aus anderen Daten
  gebildet als die, mit denen passport-local und die DB das Konto finden.
- **Fix:** Vor `passport.authenticate` den Body strikt validieren (`username` = `usernameField`-Regel ASCII 3–30, `password`
  String ≤ 1024) und Requests mit `username`/`password` im Query mit 400 abweisen; passport nur die validierten Werte geben
  (eigene Verify-Funktion statt passport-local oder `req.query` leeren). Den Sperrschlüssel aus dem **gefundenen Konto**
  bilden (`u:<user.id>`; für unbekannte Namen der validierte ASCII-Name), damit Schreibvarianten nie einen eigenen Zähler
  bekommen. Dieselbe Normalisierung (ASCII-only) bei `getUserByUsername`/`getUserByEmail`. Zusammen mit der Umstellung der
  Login-Sperre aus SEC-001 umsetzen.

### [SEC-005] Admin-Einstellungen ohne Wertprüfung und ohne Owner-Vorbehalt: Admin mit `settings` sperrt Owner aus und löscht den Audit-Trail
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Quelle:** AUTHZ-STAFF-3, INPUT-3
- **Ort:** `server/routes/admin.ts:529-544`; `server/services/settings.ts:61-85`; `server/routes/index.ts:237-251`;
  `server/db-maintenance/retention.ts:24-28`, `:93-97`
- **Code:**
  ```ts
  // admin.ts:529-538 – jede nicht-readonly Einstellung, Wert ungeprüft
  router.patch("/settings/:id", hasPermission("settings"), async (req, res) => { ... const { value } = req.body; ...
      if (existing.isReadonly) return res.status(403).send("Setting is readonly");
      await SettingsService.set(req, existing.category, existing.key, value);
  // settings.ts:75 – beliebiger Typ wird gespeichert
  const plainValue = typeof value === "string" ? value : JSON.stringify(value);
  // routes/index.ts:244-246 – Allowlist gilt auch für Owner, ohne Ausnahme
  if (allowed.some((a) => a.replace(/^::ffff:/, "") === ip)) return next();
  return res.status(403).json({ error: "Forbidden" });
  ```
- **Angriff:** Admin mit nur `settings` (`s7-settings-allowlist.ts`, `s10-retention.ts`; zusätzlich mit dem Owner nachgestellt, `t5-settings.ts`):
  1. `PATCH /api/admin/settings/16` (`security.admin_ip_allowlist`) `{value:"<eigene IP>"}` bzw. `{"value":"203.0.113.250"}` → 200.
     Danach Owner `GET /api/admin/users` → 403, jeder `/api/admin/*`-Aufruf des Owners → `403 {"error":"Forbidden"}`, auch
     das Zurücksetzen `PATCH /api/admin/settings/16 {value:""}` → 403. Nur der Angreifer kommt noch in `/api/admin`; der Owner
     kann ihn über die App weder entfernen noch herabstufen (alle Benutzer- und Gruppenrouten liegen unter `/api/admin`).
  2. `PATCH /api/admin/settings/<data_retention_days>` `{value:"1"}` → 200. Beim nächsten Retention-Lauf (täglich bzw. 2 min
     nach Start) wird alles gelöscht, was älter als 1 Tag ist: Der Audit-Eintrag `user.delete_account` (aus SEC-002, für den
     Test auf 3 Tage gealtert) war nach dem Lauf weg (`count = 0`).
  3. Weitere ungeprüft gespeicherte Werte (alle 200): `site_name` mit 900 000 Zeichen (danach an jeden anonymen Besucher über
     `GET /api/public/settings` ausgeliefert: 900 127 Bytes pro Seitenaufruf), `maintenance_mode` = `{"evil":true}`,
     `post_cooldown_seconds` = `-100`, `session_timeout_minutes` = `"abc"`, `support_email` = `["a",{"b":1}]`,
     `max_upload_size_mb` = `1e308`.
- **Auswirkung:** Ein Admin mit dem Recht „Plattform-Einstellungen“ entzieht allen Owners und Admins die gesamte Admin-API
  (Sperren, Gruppen, Einstellungen); Wiederherstellung nur per direktem Datenbankzugriff (zusätzlich bis zu 5 min
  Settings-Cache). Er vernichtet die Spuren eigener früherer Admin-Aktionen, schaltet Wartungsmodus, Registrierung oder
  Session-Timeout für alle, erzeugt Bandbreitenverstärkung zu Lasten aller Besucher und unsinnige Konfigurationszustände, die
  die Lesestellen nur zufällig abfangen (`parseInt`, `=== "true"`).
- **Ursache:** Alle Einstellungen hängen an einer Berechtigung; sicherheitskritische Schlüssel (`admin_ip_allowlist`,
  `data_retention_days`, `session_timeout_minutes`, `maintenance_mode`) sind nicht Owner-vorbehalten. Der Endpunkt übernimmt
  `value` beliebigen Typs und Umfangs, `valueType` der Zeile wird beim Schreiben nicht beachtet. Die Allowlist hat weder
  Formatprüfung noch Schutz gegen Selbst-/Owner-Aussperrung.
- **Fix:** Pro Einstellung ein Schema und eine erforderliche Rolle/Berechtigung (Spalte oder feste Liste im `SettingsService`):
  Boolean nur `true/false`, Integer mit Wertebereich, Texte mit Längengrenze, `admin_ip_allowlist` nur gültige IP/CIDR-Liste,
  Mindest-Retention (z. B. ≥ 30 Tage); alles andere 400. `security.*`-Schlüssel und Wartungsmodus nur für Owner. Eine
  Allowlist-Änderung nur annehmen, wenn die Adresse des aufrufenden Owners enthalten ist; Owner (oder einen per
  Umgebungsvariable gesetzten Notfallzugang) von der Allowlist ausnehmen.

### [SEC-006] Admin-Rolle ohne jedes Gruppenrecht löscht fremde Inhalte, übernimmt Communities und liest private Communities
- **Schweregrad:** Medium – DATA-11 bewertet Low; übernommen wird Medium aus AUTHZ-USER-3/AUTHZ-STAFF-7, weil der rechtelose Admin nicht nur liest, sondern Communities übernimmt und fremde Inhalte löscht.
- **Status:** Bestätigt (Teil Sicht auf Shadow-Inhalte über `isStaff`: Verdacht, nur aus Code). Der in AUTHZ-STAFF-7 als Verdacht geführte Community-Teil ist durch AUTHZ-USER-3 (Übernahme) und DATA-11 (Lesen) bestätigt.
- **Quelle:** AUTHZ-USER-3, AUTHZ-STAFF-7, DATA-11
- **Ort:** `server/utils/permissions.ts:9-14`; `server/routes/posts.ts:365-369`; `server/routes/comments.ts:142-145`;
  `server/routes/communities.ts:27`, `:366-371` (Moderator hinzufügen), `:426-431` (Einladen), `:479-484` (Rollen ändern),
  `:550`; `server/utils/community-access.ts:5`, `:11-19`, `:27`, `:33-34`, `:72`
- **Code:**
  ```ts
  // permissions.ts:10-11 – nur Rolle, keine Gruppenberechtigung
  if (requestingUser.role === 'owner') return true;
  if (requestingUser.role === 'admin' && targetUserRole !== 'owner') return true;
  // communities.ts:27 und :482
  const isGlobalStaff = (user: any) => user?.role === "admin" || user?.role === "owner";
  if ((!currentMember || currentMember.role !== "owner") && !isGlobalStaff(req.user)) { return fail(res, 403, "Only owners can change member roles"); }
  // community-access.ts:5 und :17 (canViewCommunity) – unabhängig von admin_groups
  export const isStaff = (user: any) => !!user && (user.role === "owner" || user.role === "admin");
  if (isStaff(user)) return true;
  ```
- **Angriff:** Admin ohne Admin-Gruppe (`GET /api/admin/stats` bzw. `/api/admin/reports` → `403 PERMISSION_DENIED`):
  1. Inhalte löschen (`s4-tickets-reports.ts`, `s9b-comment.ts`): `DELETE /api/posts/<post eines Admins mit users/groups/security/settings>`
     → 204, `DELETE /api/posts/<user-post>` → 204, `DELETE /api/comments/<user-kommentar>` → 204,
     `DELETE /api/comments/<kommentar des Admins mit mehr Rechten>` → 204.
  2. Community übernehmen (private Community P): `POST /api/communities/5/moderators {"userId":<eigene ID>}` → 200;
     `PATCH /api/communities/5/members/<eigene ID>/role {"role":"owner"}` → 200; `PATCH /api/communities/5/members/<M>/role {"role":"member"}`
     → 200 (Gründer degradiert), dann `DELETE /api/communities/5/members/<M>` → 200 (Gründer entfernt). Ebenso Mitglieder einladen (`:426`).
  3. Private Communities lesen (`e5-staff.ts`): `GET /api/posts?communityId=<privat>` → Titel und Text der Beiträge;
     `GET /api/communities/<id>/members` → 200.
  4. Laut Code zusätzlich Sicht auf Shadow-Inhalte (`community-access.ts:66-72`, nicht nachgestellt).
- **Auswirkung:** „Keine Gruppe = keine Sonderrechte“ (`middleware/auth.ts:72`) gilt nicht: jeder Admin-Account – auch einer,
  dem der Owner bewusst keine oder nur Nebenrechte (z. B. `analytics`) gegeben hat – moderiert plattformweit Inhalte
  (auch von Admins mit mehr Rechten), wird Owner jeder Community, entfernt deren Gründer, bannt Mitglieder und liest alle
  privaten Inhalte, Meldungen und Mitgliederlisten. Zugriffe werden nicht protokolliert.
- **Ursache:** Content- und Community-Befugnisse hängen an `role`, nicht an einer Gruppenberechtigung (`canDeleteContent`,
  `isGlobalStaff`, `isStaff`); Staff-Eingriffe in Communities und Lesezugriffe auf private Inhalte werden nicht geloggt.
- **Fix:** Zentral in `server/utils/permissions.ts` eine Funktion `canActAsCommunityStaff(user)` = Owner oder Admin mit
  einem Recht (z. B. `reports` oder neues `communities`) über `userHasPermission`. Verwenden in `canDeleteContent` für
  Nicht-Autoren (async, plus Hierarchie aus SEC-002), statt `isGlobalStaff` in `communities.ts:367`, `:426`, `:482` (und alle
  übrigen Verwendungen), und statt `isStaff` in `community-access.ts` (`canViewCommunity`, `canParticipateInCommunity`,
  `hiddenCommunityIds`, Shadow-Sicht). Staff-Eingriffe in Communities und Staff-Lesezugriffe auf private Inhalte ins
  Activity-Log schreiben. Siehe auch SEC-013 (Lösch-Wege zentralisieren).

### [SEC-007] Bildverarbeitung ohne wirksame Arbeitsgrenze: ein Konto legt den Server ~45 s lahm (animierte GIFs)
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Quelle:** INPUT-1
- **Ort:** `server/utils/file-upload.ts:61`, `:94-95`, `:101`; `server/routes/posts.ts:159-180`, `:194`; `server/routes/themes.ts:111`, `:127-135`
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
- **Auswirkung:** Jeder angemeldete Benutzer kann mit 4 MB Upload den Dienst für alle (auch anonyme Besucher) für ~45 s
  praktisch stilllegen und den Speicher um ~3 GB treiben; in Schleife ist der Dienst dauerhaft gestört, in einem Container mit
  Speicherlimit droht der OOM-Abbruch (nicht ausgelöst). Der Theme-Endpunkt hat keine Mengenbegrenzung (nur `apiLimiter`
  1000/15 min); `POST /api/posts` blockt Wiederholungen erst nach getaner Arbeit. Betroffen ist alles, was den
  libuv-Threadpool braucht (gzip über `compression`, Dateizugriffe, bcrypt beim Login): vier sharp-Jobs belegen alle 4 Threads.
- **Ursache:** Die Grenze von 1,5 Gigapixel pro Animation begrenzt die Arbeit nicht praktikabel (Dekodieren + GIF-Neukodierung
  von 1,5 GP dauert ~40 s CPU); es gibt weder ein Limit für gleichzeitige Bildjobs noch ein sharp-Timeout, und die
  Cooldown-Prüfung steht hinter der teuren Verarbeitung.
- **Fix:** Zentral in `sanitizeImage`: Gesamtbudget für Animationen drastisch senken (z. B. ≤ 100 MP gesamt, ≤ 200 Frames,
  Frames ≤ 4096×4096), `sharp(...).timeout({ seconds: 10 })` setzen und alle sharp-Aufrufe (`sanitizeImage`,
  `processProfileImage`) über eine globale Warteschlange mit 1–2 parallelen Jobs laufen lassen (z. B. `p-limit`; ggf.
  Worker-Prozess). In `POST /api/posts` die Cooldown-Bedingung **vor** der Verarbeitung prüfen (atomare Prüfung beim Insert
  bleibt); Upload-Routen (`/api/user/themes/background`, `/api/profile-upload`, `/api/posts`) mit einem eigenen Limiter pro
  Konto versehen (siehe SEC-033).

### [SEC-008] Multipart-Routen ohne Feldlimits: ein Request belegt beliebig viel Speicher
- **Schweregrad:** Medium
- **Status:** Bestätigt (INPUT-2 nachgestellt; LOGIC-INFRA-6 hatte denselben Punkt als Verdacht)
- **Quelle:** INPUT-2, LOGIC-INFRA-6
- **Ort:** `server/utils/file-upload.ts:204` (Theme-Hintergrund), `:238` (Profilbild); genutzt in `server/routes/themes.ts:111`
  und `server/routes/users.ts:390`; zum Vergleich begrenzt `server/utils/file-upload.ts:171` (Posts)
- **Code:**
  ```ts
  limits: { fileSize: 5 * 1024 * 1024 }                    // file-upload.ts:204 themeBackgroundUpload
  limits: { fileSize: PROFILE_IMAGE_MAX_BYTES, files: 1 }  // file-upload.ts:238 profileUpload
  // zum Vergleich postUpload (file-upload.ts:171): { fileSize, files: 1, fields: 20, fieldSize: 256 * 1024 }
  ```
- **Angriff:** (angemeldeter Benutzer mit CSRF-Token) Multipart-Body mit N Textfeldern à knapp 1 MB (busboy-Standard
  `fieldSize`) per `Transfer-Encoding: chunked` (`t2-multipart-mem.ts`). multer liest alle Felder nach `req.body` (`fields`/`parts`
  ohne Vorgabe unbegrenzt, `multer@2.5.0`/`busboy@1.6.0`); erst danach antwortet die Route 400.
  - `POST /api/user/themes/background`, 300 Felder: RSS 128 → **482 MB** (bleibt nach der Anfrage belegt).
  - `POST /api/profile-upload`, 600 Felder (frischer Server): RSS 203 → **868 MB**.
  - Gegenprobe `POST /api/posts` (Limits gesetzt): 300 Felder → 400, kein Anstieg.
  - 4 × 500 Felder parallel an den Theme-Endpunkt: RSS **1 722 MB**.
- **Auswirkung:** Speichererschöpfung bis Absturz des Node-Prozesses (alle Sitzungen) durch einen angemeldeten Benutzer mit
  wenigen parallelen Requests; der Bedarf wächst linear mit Größe und Parallelität bis zum Heap-/Containerlimit. Hinter dem in
  `DEPLOYMENT.md:277` gezeigten Nginx (`client_max_body_size 10M`) ist der einzelne Request auf 10 MB begrenzt; ohne Proxy
  (Compose veröffentlicht Port 5000 direkt) gilt keine Grenze. `apiLimiter` zählt nur Requests.
- **Ursache:** Die Limits werden pro multer-Instanz einzeln gepflegt; zwei der drei Instanzen setzen nur die Dateigröße, weder
  `fields`, `fieldSize` noch `parts`. Die globale 1-MB-Grenze von `express.json` gilt für Multipart nicht.
- **Fix:** Eine zentrale Fabrik für multer-Instanzen mit sicheren Standardwerten (`fields` ≤ 10, `fieldSize` ≤ 16 KB,
  `parts` ≤ 12, `files: 1`, `headerPairs`) und für alle drei Instanzen verwenden (`postUpload`, `themeBackgroundUpload`,
  `profileUpload`); zusätzlich ein Gesamtlimit pro Request in der App (`Content-Length` bzw. gezählte Bytes ablehnen), nicht nur
  im optionalen Proxy.

### [SEC-009] Hochgeladene Dateien ohne Zugriffskontrolle, öffentlich cachebar und nie gelöscht
- **Schweregrad:** Medium
- **Status:** Bestätigt (Teil Vorhersagbarkeit der Dateinamen aus `Math.random()`: Verdacht, nicht nachgestellt)
- **Quelle:** AUTHZ-USER-2, DATA-2
- **Ort:** Auslieferung `server/index.ts:89-109`; Dateinamen `server/utils/file-upload.ts:141-142`, `:178-179`, `:212-213`;
  kein Löschen: `server/storage/content-storage.ts:253-277` (`deletePost`), `server/routes/reports.ts:120-126`,
  `server/routes/admin.ts:320-350` (Kontolöschung), `server/auth.ts:630-637` + `server/routes/users.ts:405-450` (Avatar-Wechsel),
  `server/db-maintenance/account-data.ts:47-87`
- **Code:**
  ```ts
  // server/index.ts:89-108 – vor Session/Ban-Check/Rate-Limit, keine Prüfung, wer die Datei sehen darf
  app.use("/uploads", (req, res, next) => { …
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      next();
    }, express.static(uploadsDir, { index: false, redirect: false, dotfiles: 'ignore', fallthrough: false }));
  // file-upload.ts:142 (ebenso :179, :213)
  const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1E9)}`;
  ```
- **Angriff:**
  1. (anonym; realistisch: Ex-Mitglied, gekicktes/gebanntes Mitglied, jeder mit dem Link) Mitglied postet ein Bild in eine
     private Community → `mediaUrl = 1797932712963-211503898.png`. Anonym `GET /uploads/<datei>` → **200**, `image/png`,
     `Cache-Control: public, max-age=31536000, immutable`, während `GET /api/posts/<id>` für Nicht-Mitglieder 404 ist
     (AUTHZ-USER `probe.mts`, DATA `e3-private-community.ts`). Auch der Account-gebannte Benutzer erhält 200; ein gekicktes
     Mitglied behält über die einmal gesehene URL dauerhaft Zugriff.
  2. Der Owner löscht den Beitrag (`DELETE /api/posts/3` → 204) – die Datei bleibt anonym abrufbar (200) (`e4-deletion.ts`).
  3. Ein Benutzer lädt einen Avatar hoch und ersetzt ihn: der alte Avatar bleibt abrufbar (200); nach
     `DELETE /api/admin/users/<id>` ist auch der aktuelle Avatar weiter abrufbar (200).
  4. (Verdacht) Dateinamen = ms-Zeitstempel + `Math.random()` (kein CSPRNG); aus mehreren eigenen Uploads ließe sich der
     Generator-Zustand möglicherweise rekonstruieren. Ohne das ist das Leck an die Kenntnis der URL gebunden.
- **Auswirkung:** Die Mitgliedschaftsprüfung privater Communities gilt nicht für Bilder/Videos; Medien bleiben nach Kick, Ban
  oder Post-Löschung erreichbar und dürfen von Proxys/CDNs ein Jahr gecacht werden. „Gelöschte“ Beiträge, ersetzte
  Profilfotos und Fotos gelöschter Konten bleiben öffentlich und unbegrenzt gespeichert (Lösch-/Speicherbegrenzungspflicht).
  Zusammen mit SEC-030 lässt sich privates Material auf einer öffentlichen Profilseite zeigen.
- **Ursache:** Statische Auslieferung des gesamten Upload-Ordners vor jeder Authentisierung, ohne Bezug zu Beitrag/Community;
  Zugriff wird nur über die Geheimhaltung des Dateinamens gesteuert. Kein Code entfernt Dateien (kein `unlink` in
  `server/storage/*`, `deletePost`, Report-Auflösung, Admin-Löschung, Profil-Update).
- **Fix:**
  - Medien von Posts mit `communityId` einer privaten Community über eine Route ausliefern, die `canViewPost` prüft (Lookup
    `posts.media_url` → Post → `canViewCommunity`), mit `Cache-Control: private, no-store` (oder signierte, kurzlebige URLs);
    öffentliche Medien können statisch bleiben (oder getrennte Ordner `uploads/public` / `uploads/private`).
  - Dateinamen in allen drei Multer-Konfigurationen mit `crypto.randomBytes(16)` erzeugen.
  - Zentral eine Funktion `deleteUploadFile(name)` (Pfad nur im Upload-Ordner) und sie in `deletePost` (beide DB-Zweige), beim
    Ersetzen von `avatarUrl/coverUrl/profilePictureUrl` und in `purgeAccountData` (Avatar, Cover, Medien der Beiträge,
    Theme-Hintergründe `theme-bg-u<id>-*`) aufrufen; ein Aufräumjob für verwaiste Dateien (siehe SEC-039).

### [SEC-010] Benachrichtigungen tragen Inhalte privater Communities zu Nicht-Mitgliedern (Erwähnte, gekickte/gebannte Autoren) – per API und WebSocket
- **Schweregrad:** Medium – LOGIC-INFRA-9 bewertet den Erwähnungs-Teil Low; übernommen wird Medium aus AUTHZ-USER-5/DATA-3/INPUT-4, weil fremde private Inhalte (nicht nur Spam) an Personen außerhalb der Community gehen.
- **Status:** Bestätigt
- **Quelle:** AUTHZ-USER-5, DATA-3, INPUT-4, LOGIC-INFRA-9 (Teil a; Teil b → SEC-034)
- **Ort:** `server/services/notification-service.ts:43-78` (`notify`, keine Sichtbarkeitsprüfung, WebSocket-Push `:68`),
  `:83-108` (`notifyMentions`, Vorschau `:99`); Aufrufe `server/routes/comments.ts:40-57` (`:42`, `:54`),
  `server/routes/posts.ts:225`, `:449-459`
- **Code:**
  ```ts
  // comments.ts:40-50 – Post-Autor bekommt den Kommentartext, egal ob er die Community noch sehen darf
  if (post.authorId && post.authorId !== comment.authorId) {
      await notificationService.notify({ userId: post.authorId, actorId: comment.authorId, type: "comment_post",
          postId: post.id, commentId: comment.id, preview: comment.content.slice(0, 100), … });
  }
  // notification-service.ts:91-99 – jeder erwähnte Name wird ohne Sichtbarkeitsprüfung benachrichtigt, mit 100 Zeichen Vorschau
  const user = await storage.getUserByUsername(username);
  if (user && user.id !== actorId && !notifiedUserIds.has(user.id)) {
    await this.notify({ userId: user.id, actorId, type: …, preview: content.slice(0, 100), actionUrl: … });
  ```
- **Angriff:**
  1. Gekickter Autor (passiv): A postet in der privaten Community P und wird gekickt; `GET /api/posts/9` für A → 404. Der
     Community-Owner kommentiert A's Post „SECRET plan for the private group, do not leak“ → A erhält `comment_post` mit
     `preview: "SECRET plan for the private group, do not leak"` (DB `notifications` id 18, `GET /api/notifications`) sowie
     `like_post` mit dem Post-Titel (AUTHZ-USER). Ebenso per REST **und** WebSocket-Frame (`e3-private-community.ts`), und
     ebenso für aus der Community gebannte Autoren (`banUserFromCommunity` entfernt die Mitgliedschaft).
  2. Erwähnung eines Nichtmitglieds in einem Kommentar: Nichtmitglied `GET /api/posts/6` → 404, aber in
     `GET /api/notifications` `"@privOut_… CONFIDENTIAL: merger with ACME on 2027-01-15"` samt `actionUrl` `/post/6#comment-29`
     (`t4-private-mention.ts`); ebenso `mention_comment` mit `preview: "@eve look: the secret plan is XYZ …"` per REST und als
     WebSocket-Frame `{"type":"notification","data":{…"preview":…}}` (`e3`), und `mention_comment` mit 100 Zeichen
     Kommentartext an ein gekicktes Mitglied (`probe*`).
  3. Erwähnung in einem Community-**Post**: `non-member GET /api/posts/:id: 404`, Benachrichtigung `mention_post "@… internal: the launch date is 2027-03-01 …"` (`mention.mts`).
- **Auswirkung:** Bis zu 100 Zeichen jedes neuen Kommentars unter eigenen alten Posts und jedes Posts/Kommentars mit einer
  Erwähnung erreichen Personen, die die Community nicht sehen dürfen (gekickte/gebannte Ex-Mitglieder lesen dauerhaft mit),
  live per WebSocket und in der Benachrichtigungsliste; Erwähnungen leiten Inhalte nach außen, ohne dass der Schreibende es merkt.
- **Ursache:** Benachrichtigungen werden nach Beziehung (Autor/Erwähnung) verschickt; `notify()` prüft nur Präferenzen und
  Shadow-Ban, nicht die zentrale Sichtbarkeitsregel `canViewPost`.
- **Fix:** Zentral in `NotificationService.notify`: hat die Payload `postId`, den Beitrag laden und für den Empfänger
  `canViewCommunity(recipient, post.communityId)` plus Shadow-Regel (und künftig die Privat-Regel aus SEC-011) prüfen; sonst
  nicht benachrichtigen bzw. ohne `preview`/`title`. Betrifft `comment_post`, `like_post`, `like_comment`, `mention_post`,
  `mention_comment`; `notifyMentions` nutzt `notify` und ist damit abgedeckt (`comments.ts:42,54`, `posts.ts:225,451`).

### [SEC-011] „Privates Konto“ verbirgt Beiträge und Kommentare nur auf der Profilseite
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Quelle:** DATA-1
- **Ort:** `server/routes/users.ts:44-48` (einzige Prüfung), `server/utils/community-access.ts:87-91` (`canViewPost`), `:106-112`
  (`filterVisiblePosts`), `server/routes/posts.ts:235-241`, `:288-319`, `:472-492`
- **Code:**
  ```ts
  // users.ts:48 – nur die Profil-Unterrouten /posts, /comments, /liked nutzen das
  const canSeeContentOf = (req: Request, user: User) => !user.isPrivate || !!viewerOf(req);
  // community-access.ts:88-90 – die zentrale Regel kennt private Profile nicht
  export async function canViewPost(req: Request, post: PostLike): Promise<boolean> {
    if (!(await canViewCommunity(req.user, post.communityId))) return false;
    return !(await shadowHiddenAuthors(req, [post.authorId])).has(post.authorId);
  }
  ```
- **Angriff:** (anonym) Benutzerin `alice` setzt „Privates Konto“ (UI: „Only members can see your content.“ / „Log in to see
  the posts, comments and likes of this account.“), schreibt einen Beitrag und kommentiert bei `bob`. Anonym:
  `GET /api/users/alice/posts|comments|liked` → `403 PRIVATE_PROFILE` (wie versprochen), aber `GET /api/posts` enthält Alices
  Beitrag mit Titel/Text/Autor, `GET /api/posts/<aliceId>` → 200 mit vollem Inhalt und Autor-Objekt (inkl. `bio`, `location`),
  `GET /api/posts/<bobPost>` und `GET /api/posts/<bobPost>/comments` liefern Alices Kommentar mit Benutzername (`e1-private-profile.ts`).
- **Auswirkung:** Was die Oberfläche als „nur für Mitglieder“ verspricht, ist für Suchmaschinen/Scraper ohne Konto vollständig
  abrufbar; nur die Profil-Unterseite ist geschützt.
- **Ursache:** Die Privat-Regel ist nur lokal in `users.ts` umgesetzt, nicht in der zentralen Sichtbarkeitsregel
  (`canViewPost`/`filterVisiblePosts`/`filterVisibleComments`/`filterShadowHidden`), die alle anderen Lesewege nutzen.
- **Fix:** Regel „Autor privat ⇒ nur angemeldete Betrachter“ zentral in `community-access.ts` ergänzen (`canViewPost`,
  `filterVisiblePosts`, `filterVisibleComments` und eine Kommentar-Variante für `GET /api/posts/:id` +
  `GET /api/posts/:postId/comments`); `canSeeContentOf` in `users.ts` durch diese Regel ersetzen. Alternativ den UI-Text auf das
  tatsächliche Verhalten ändern.

### [SEC-012] Admin-IP-Allowlist deckt nur `/api/admin` ab und lässt bei Fehlern durch
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Quelle:** AUTHZ-STAFF-4
- **Ort:** `server/routes/index.ts:235-251`; betroffen: `server/routes/security.ts:20`, `:66`, `server/routes/reports.ts:20`, `:100`,
  `server/routes/tickets.ts:71`, `:81-108`, `:214-295`, `server/routes/posts.ts:367`, `server/routes/comments.ts:143`,
  `server/routes/communities.ts:27`, `server/staff-assets.ts:58-65`, WebSocket `server/routes/index.ts:327-377`
- **Code:**
  ```ts
  // index.ts:238 – nur dieser Präfix
  app.use("/api/admin", async (req, res, next) => { ...
  // index.ts:247-250 – Fehler → durchlassen
  } catch (err) { logger.error('security', "admin_ip_allowlist check failed", err); return next(); }
  ```
- **Angriff:** Allowlist auf Adresse A gesetzt; Admin mit `stress_test, reports, tickets, users` von Adresse B
  (`s7-settings-allowlist.ts`): `GET /api/admin/users` → 403 (abgedeckt), aber `GET /api/security/stress-test/available` → 200,
  `GET /api/reports` → 200, `GET /api/tickets/stats` → 200, `GET /api/tickets` → 200 (alle Tickets),
  `DELETE /api/posts/<fremder Post>` → 204. `POST /api/security/stress-test` (Last auf den Produktionsprozess, SEC-020) liegt
  ebenso außerhalb.
- **Auswirkung:** Eine gestohlene Admin-Sitzung oder ein Admin außerhalb des freigegebenen Netzes nutzt weiter Stress-Tests
  (DoS des Live-Servers), Report-Auflösung (löscht Inhalte), Ticket-Moderation, globale Inhalts- und Community-Rechte. Die
  Einstellung verspricht „IP addresses allowed to access the admin dashboard“, schützt aber nur einen Teil.
- **Ursache:** Die Allowlist ist an einen URL-Präfix gebunden statt an Staff-Befugnisse; Staff-Rechte stecken auch in
  `/api/security`, `/api/reports`, `/api/tickets`, Content-/Community-Routen, Staff-Assets und WebSocket. Lesefehler → `next()`.
- **Fix:** Die Prüfung in eine Funktion `staffNetworkAllowed(req)` legen und überall dort anwenden, wo Staff-Befugnis gewährt
  wird: `staffOnly`/`isAdmin`/`isOwner`/`hasPermission` (`middleware/auth.ts`), `userHasPermission`/`canDeleteContent`
  (`utils/permissions.ts`), `isStaff` (`utils/community-access.ts`), `isGlobalStaff` (`communities.ts`), `staffAssetGuard`,
  WebSocket-Upgrade für Staff. Bei Lesefehler der Einstellung ablehnen (fail closed). Mit SEC-005 (Wertprüfung, Owner-Ausnahme)
  und SEC-003 (vertrauenswürdige Client-IP) zusammen umsetzen.

### [SEC-013] Report-Auflösung löscht Inhalte von Owners (Owner-Schutz fehlt nur hier)
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Quelle:** AUTHZ-STAFF-6
- **Ort:** `server/routes/reports.ts:114-126` (vgl. `server/utils/permissions.ts:9-14`, `server/services/bulk-action-service.ts:187-189`)
- **Code:**
  ```ts
  // reports.ts:114-125 – löscht ohne Blick auf den Autor
  if (status === "resolved") { ... if (report.discussionId) { await storage.deletePost(report.discussionId); }
      else if (report.postId) { await storage.deletePost(report.postId); } else if (report.commentId) { await storage.deleteComment(report.commentId); }
  ```
- **Angriff:** Admin mit nur `reports` (`s4-tickets-reports.ts`): `DELETE /api/posts/<owner-post>` → 403, `POST /api/admin/bulk/posts`
  → „posts of owners cannot be deleted“. Aber: `POST /api/reports {postId:<owner-post>}` (meldet selbst) → 201, dann
  `PATCH /api/reports/<id> {status:"resolved"}` → 200, `GET /api/posts/<owner-post>` → 404 (gelöscht).
- **Auswirkung:** Die Owner-Schutzregel für Inhalte wird mit zwei Anfragen umgangen; dasselbe Muster löscht beliebige Posts und
  Kommentare anderer Admins (auch solcher mit mehr Rechten).
- **Ursache:** Drei Lösch-Wege mit drei verschiedenen Regeln; `PATCH /api/reports/:id` ruft `storage.deletePost/deleteComment`
  direkt auf, ohne `canDeleteContent`.
- **Fix:** Eine zentrale Funktion `staffDeleteContent(caller, target)` (Autor laden, `canDeleteContent` bzw. Hierarchie aus
  SEC-002/SEC-006 anwenden, protokollieren) und von `reports.ts:114-126`, `posts.ts:367`, `comments.ts:143` und
  `bulk-action-service.ts:172-202` nutzen. Bei abgelehntem Löschen den Report nicht als „resolved“ schließen. Datei- und
  Karma-Bereinigung beim Löschen siehe SEC-009/SEC-032.

### [SEC-014] Ticket-Staff schreibt Antworten des Owners und der Ticket-Ersteller um oder löscht sie
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Quelle:** AUTHZ-STAFF-5 (Phase-0-Kandidat 2)
- **Ort:** `server/services/ticket-service.ts:311-318`; `server/routes/tickets.ts:252-295`
- **Code:**
  ```ts
  // ticket-service.ts:315-316
  if (comment.isInternal && user.role !== "owner") return "not_found" as const;
  if (comment.authorId === user.id || isStaff) return "ok" as const;
  ```
- **Angriff:** Admin mit nur `tickets` (`s4-tickets-reports.ts`): Owner antwortet „Owner says: refund approved“, Ersteller
  antwortet „Alice: thanks“. `PATCH /api/tickets/1/comments/<owner-kommentar>` `{content:"Owner says: refund DENIED"}` → 200;
  `PATCH …/<ersteller-kommentar>` `{content:"Alice: I withdraw my complaint"}` → 200; der Ersteller sieht danach beide
  gefälschten Texte (Owner-Antwort als „Support“, eigener Kommentar unter seinem Namen). `DELETE …/<owner-kommentar>` → 204,
  auch der Owner sieht seine Antwort nicht mehr.
- **Auswirkung:** Integrität der Support-Kommunikation: Staff mit Nebenrecht legt Owner und Nutzern Aussagen in den Mund bzw.
  entfernt Owner-Entscheidungen, ohne Spur (kein Änderungsvermerk, kein Activity-Log bei Edit/Delete). Die Oberfläche
  (`client/src/pages/tickets/TicketDetailPage.tsx`) bietet gar kein Bearbeiten/Löschen an – die Befugnis existiert nur in der API.
- **Ursache:** `isStaff` (= Berechtigung `tickets`) gibt Schreibrecht auf jeden nicht-internen Kommentar, ohne Rang des Autors
  und ohne Unterschied zwischen Bearbeiten und Entfernen.
- **Fix:** In `checkCommentAccess`: Bearbeiten nur durch den Autor; Entfernen durch Staff nur für Kommentare von Nicht-Staff
  (bzw. nach `canActOnAccount` aus SEC-002), Owner-Kommentare nur durch Owner; Moderations-Löschungen protokollieren
  (`activityLogger`) und als „entfernt“ markieren statt still zu löschen.

### [SEC-015] Community-Moderatoren erledigen Plattform-Meldungen – auch über eigene Inhalte – und entziehen sie dem Staff
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Quelle:** AUTHZ-USER-1
- **Ort:** `server/routes/communities.ts:573-600`, `server/storage/security-storage.ts:105-144`, `client/src/staff/pages/dashboard.tsx:817`, `:831`, `:862`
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
  // dashboard.tsx:817 / 831 – Staff-Buttons nur für "pending" (ebenso :862)
  disabled={updateReportMutation.isPending || r.status !== "pending"}
  ```
- **Angriff:** (Community-Owner oder -Moderator)
  1. M (Owner von C1) veröffentlicht in C1 einen regelwidrigen Post. B meldet ihn (`POST /api/reports` → 201, Meldung #2 `pending`).
  2. M ruft `PATCH /api/communities/1/reports/2 {"status":"rejected"}` → **200**.
  3. `GET /api/admin/reports?status=pending` (Owner) enthält Meldung #2 nicht mehr; der Post bleibt abrufbar (`GET /api/posts/8` → 200).
  4. Reiner Moderator (`probe2`): Meldung über eigenen Post → `PATCH …/reports/3 {"status":"resolved"}` → 200,
     `/api/admin/stats` `pendingReports` 2 → 1, Post bleibt (`GET /api/posts/11` → 200); im Staff-Dashboard sind „Lösen/Ablehnen“ jetzt deaktiviert.
  5. Umgekehrt setzt der Moderator eine vom Staff bereits abgelehnte Meldung wieder auf `pending` → 200.
- **Auswirkung:** Jeder Community-Owner/-Moderator (Community anlegen braucht nur 200 Karma, siehe SEC-032) kann Meldungen über
  Inhalte seiner Community – auch über eigene Posts und Kommentare – unterdrücken, bevor der Plattform-Staff sie sieht;
  „resolved“ löscht dabei, anders als die Staff-Route, nichts. Staff-Entscheidungen können zurückgedreht werden. Die
  Plattform-Moderation ist für Community-Inhalte umgehbar.
- **Ursache:** Community- und Plattform-Meldungen sind derselbe Datensatz (`reports`) mit gemeinsamem Status; die
  Community-Route schreibt ihn ohne Einschränkung.
- **Fix:** Community-Entscheidung als eigenes Feld (`community_status`, `community_handled_by`) statt `reports.status`; der
  Staff-Status bleibt `pending`, bis Staff entscheidet. Mindestens: keine Bearbeitung von Meldungen über Inhalte, deren Autor der
  Moderator selbst (oder ein Owner/Moderator derselben Community) ist, und keine Änderung von Meldungen mit `resolved_by` eines
  Staff-Mitglieds. Betrifft nur `PATCH /api/communities/:id/reports/:reportId`.

### [SEC-016] Benutzer werden ohne Zustimmung als Mitglied oder Moderator eingetragen
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Quelle:** AUTHZ-USER-4
- **Ort:** `server/routes/communities.ts:356-412` (`addCommunityMember(..., "moderator")` Zeile 393), `:415-466` (`addCommunityMember(..., "member")` Zeile 449)
- **Code:**
  ```ts
  // communities.ts:429 – invite: Mods UND Owner
  if (!isGlobalAdmin && (!currentMember || (currentMember.role !== "owner" && currentMember.role !== "moderator"))) { ...403 }
  await storage.addCommunityMember(communityId, targetUserId, "member");      // :449
  // communities.ts:393 – Nicht-Mitglied wird direkt Moderator
  await storage.addCommunityMember(communityId, targetUserId, "moderator");
  ```
- **Angriff:** (Community-Owner bzw. -Moderator)
  1. `POST /api/communities/2/invite {"userId":V}` (private P1) → 200; V ist sofort Mitglied (`GET /api/user/communities` von V zeigt P1).
  2. `POST /api/communities/1/moderators {"userId":V}` → 200; V ist Moderator von C1, ohne je beigetreten zu sein.
  3. V verlässt P1 (`/leave` → 200), erneute Einladung → 200 (beliebig wiederholbar).
  4. Auch ein reiner Moderator kann einladen: `POST /api/communities/3/invite {"userId":V}` → 200.
- **Auswirkung:** Fremde Konten werden ungefragt öffentlich (Mitglieder-, Moderatorenliste, `moderated-communities`) mit
  beliebigen Communities verknüpft – z. B. als „Moderator“ einer anstößigen Community; private Inhalte werden ungefragt in den
  Feed gespült; Austreten hilft nicht; jede Einladung erzeugt eine Benachrichtigung (Belästigung) vom Typ
  `community_join_approved` („Anfrage angenommen“), obwohl nie angefragt wurde.
- **Ursache:** „Einladen“ und „Moderator ernennen“ schreiben die Mitgliedschaft direkt, statt eine Einladung anzulegen, die das Ziel annehmen muss.
- **Fix:** Einladungen als eigener Status (`community_join_requests` mit `status='invited'` oder eigene Tabelle); Mitgliedschaft
  erst nach `POST /api/communities/:id/invites/accept` des Ziels. Moderator-Ernennung nur für bestehende Mitglieder (sonst
  404/409) und annahmepflichtig oder zumindest ablehnbar; Rate-Limit pro Ziel nach Austritt.

### [SEC-017] Videos nur an 4–8 Bytes erkannt und byteweise gespeichert: GPS-Metadaten öffentlich, beliebige Dateien ablegbar
- **Schweregrad:** Medium – INPUT-6 bewertet Low; übernommen wird Medium aus DATA-4, weil Aufnahmeort (oft Wohnort), Gerät und Zeit der Hochladenden öffentlich werden.
- **Status:** Bestätigt
- **Quelle:** DATA-4, INPUT-6
- **Ort:** `server/utils/file-upload.ts:25-30`, `:75-79`, `:161-169`; `server/routes/posts.ts:159`, `:164-185`
- **Code:**
  ```ts
  // file-upload.ts:27-30 – MP4 = "ftyp" an Offset 4
  const ftypMatch = hex.slice(8, 16) === "66747970";
  if (mimetype === 'video/mp4' && ftypMatch) { return true; }
  // file-upload.ts:76-79 – sanitizeImage: Videos unbearbeitet
  const ext = path.extname(filepath).toLowerCase();
  if (!['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext)) {
      return; // not an image (videos are only signature-checked)
  }
  // posts.ts:159 – Typ vom Client
  const isImage = uploadedFile.mimetype.startsWith("image/");
  ```
- **Angriff:**
  1. (Datenschutz; Opfer lädt eigenes Handyvideo hoch, Angreifer = beliebiger anonymer Betrachter) MP4 mit `moov/udta/©xyz` =
     `+53.5511+009.9937/` als Beitrag hochgeladen (201). `GET /uploads/<datei>.mp4` anonym: Bytes identisch mit dem Upload,
     GPS-String enthalten (`e6-video-meta.ts`).
  2. (angemeldeter Benutzer, `t1-uploads.ts`) Datei = `00 00 00 18 'ftypisom'` + 12 Nullbytes + HTML/Skript/beliebige Bytes,
     Client-MIME `video/mp4`, Dateiname `evil.html` → 201, `mediaType: "video"`. `GET /uploads/<name>.mp4` liefert die
     **byte-identische** Datei (inkl. `<script>`) mit `video/mp4`, `nosniff` und `sandbox`-CSP. Ebenso `video/webm` mit nur
     `1a45dfa3` + Text → 201.
- **Auswirkung:** Aufnahmeort, Gerät und Aufnahmezeit von Videos sind für jeden abrufbar, obwohl Bilder bewusst von EXIF
  befreit werden (frühere Audit-Runde, `docs/SECURITY_AUDIT.md`). Beliebige Dateien lassen sich unter der Domain der Plattform
  ablegen (Malware-/Phishing-Hosting mit `.mp4`-Endung, öffentlich und 1 Jahr cachebar, siehe SEC-009). Kein XSS: Typ,
  `nosniff` und CSP-`sandbox` verhindern die Ausführung (geprüft).
- **Ursache:** Videos werden weder geparst noch neu verpackt; Metadaten-Bereinigung nur für Bilder; die Bild/Video-Entscheidung
  folgt dem vom Client gesendeten MIME-Typ.
- **Fix:** Videos serverseitig prüfen und neu verpacken (`ffprobe` zur Validierung, `ffmpeg -i in -map_metadata -1 -map_chapters -1 -c copy out`
  zum Remuxen, zusätzlich `udta`/`meta`-Boxen verwerfen) oder Video-Upload deaktivieren, bis das umgesetzt ist; Typ aus dem
  erkannten Inhalt bestimmen (z. B. `file-type` auf den vollständigen Container), nicht aus `file.mimetype`.

### [SEC-018] SQLite-Modus: Shadow-Bans wirken nicht
- **Schweregrad:** Medium
- **Status:** Bestätigt (SQLite-Modus, `USE_SQLITE=true`)
- **Quelle:** DATA-5
- **Ort:** `server/storage/user-storage.ts:33-47`, `:52-69`, `:109-127` (Zeilen roh mit `snake_case`-Spalten); Prüfungen auf
  `isShadowBanned` in `server/utils/community-access.ts:76-77`, `:137`, `server/routes/users.ts:42`, `:157`, `:217`, `:246`, `:280`,
  `server/services/notification-service.ts:50`, `server/routes/notifications.ts:33`
- **Code:**
  ```ts
  // user-storage.ts:36-46 – SQLite: SELECT * gespreizt, nur 5 Felder umbenannt; is_shadow_banned bleibt snake_case
  const user = sqlite.prepare("SELECT * FROM users WHERE id = ?").get(id);
  return { ...user, emailVerified: Boolean(user.email_verified), isAdmin: …, verified: …, isPrivate: …, createdAt: … };
  // community-access.ts:77 – liest das camelCase-Feld, das es im SQLite-Zweig nicht gibt
  return new Set(authors.filter((u: any) => !!u.isShadowBanned).map((u: any) => u.id));
  ```
- **Angriff:** (anonym / beliebiger Benutzer) SQLite-Server: Benutzer postet, Owner setzt Shadow-Ban (`POST /api/admin/bans` → 200,
  Admin-Liste zeigt `isShadowBanned: 1`). Anonym `GET /api/posts/<id>` → 200, Beitrag im Feed anderer Benutzer → `true`,
  `GET /api/users/<name>/posts` anonym → 1 Beitrag (`e9-sqlite.ts`).
- **Auswirkung:** Auf SQLite-Installationen ist der Shadow-Ban wirkungslos (Beiträge, Kommentare, Likes, Zähler,
  Benachrichtigungen des gebannten Kontos erreichen alle). Nebenbei fehlen dort `displayName`/Avatar in allen `toPublicUser`-Antworten.
- **Ursache:** Die SQLite-Zweige geben Rohzeilen statt des Drizzle-Typs `User` zurück; die Sichtbarkeitslogik liest camelCase.
- **Fix:** Eine zentrale Abbildung `rowToUser()` (alle Spalten → camelCase) in `user-storage.ts` für jeden SQLite-Pfad (`getUser`,
  `getUserByUsername`, `getUserByEmail`, `getUsersByIds`, `createUser`, `updateUserProfile`, `updateUserPassword`, `getFollowers`,
  `getFollowing`, `getMutualFollowers`, `searchUsers`) und ein Test, der Shadow-Bans in beiden DB-Modi prüft. Shadow-Ban-Lücken
  im PostgreSQL-Modus siehe SEC-027.

### [SEC-019] `ws` 8.22.0 mit Pong-Speicher-DoS (GHSA-37g9-w4hg-h9qr) für jeden eingeloggten Nutzer erreichbar
- **Schweregrad:** Medium
- **Status:** Verdacht (nicht nachgestellt: Speicher-DoS gegen den Server bewusst nicht ausgeführt)
- **Quelle:** LOGIC-INFRA-4
- **Ort:** `package-lock.json:15288-15290` (`node_modules/ws` 8.22.0), `server/routes/index.ts:324`, `:369-371`, `server/services/websocket.ts:56-63`
- **Code:** `const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });` (`server/routes/index.ts:324`) –
  automatische Pongs sind aktiv (Standard), kein Verbindungslimit pro Benutzer, kein Heartbeat.
- **Angriff:** Eingeloggter Benutzer öffnet `/ws` (Origin darf fehlen) und sendet Ping-Frames, liest aber nichts; laut
  GHSA-37g9-w4hg-h9qr (betrifft 8.0.0–8.22.2) puffert der Server die Pongs unbegrenzt. Mehrere Verbindungen pro Konto sind erlaubt.
- **Auswirkung:** Speichererschöpfung des gesamten Prozesses.
- **Ursache:** Veraltete Abhängigkeit (`npm audit --omit=dev` meldet sie als „high“, Fix ohne Major-Sprung verfügbar); kein
  Verbindungslimit, kein Heartbeat.
- **Fix:** `ws` auf ≥ 8.22.3 aktualisieren; zusätzlich Verbindungslimit pro Benutzer und Ping/Pong-Heartbeat mit Timeout in
  `server/routes/index.ts` / `server/services/websocket.ts` (derselbe Heartbeat dient der Re-Validierung aus SEC-022).

### [SEC-020] Stress-Tests im Produktionsprozess: Admin mit `stress_test` bringt den Dienst zum Absturz
- **Schweregrad:** Medium
- **Status:** Verdacht (aus dem Code; nicht ausgeführt, weil der Test den Prozess absichtlich zum Absturz bringt)
- **Quelle:** LOGIC-INFRA-5
- **Ort:** `server/services/stress-tests/memory-leak-test.ts:9-46`, `server/services/stress-tests/cpu-stress.ts:35-52`,
  `server/routes/security.ts:13-16`, `:45-48`, `server/routes/index.ts:235-251`, `:307`
- **Code:**
  ```ts
  const intensityMap = { low: 10, medium: 50, high: 200, extreme: 500 };   // memory-leak-test.ts:9, MB pro Schritt
  const interval = setInterval(() => { const chunk = Buffer.alloc(mbPerStep * 1024 * 1024, 'leak'); this.leakedMemory.push(chunk); }, 2000);  // :25-32
  await new Promise(resolve => setTimeout(resolve, testDuration));        // :44, bis 300 s, prüft isCancelled nie
  ```
- **Angriff:** Admin mit Recht `stress_test` (oder dessen gestohlene Sitzung): `POST /api/security/stress-test/memory-leak`
  `{"intensity":"extreme","duration":300}` → bis zu 75 GB Allokation im Server-Prozess; Abbruch der Verbindung stoppt den Test
  nicht. `cpu-intensive` blockiert den Event-Loop; `authentication`/`api-endpoints`/`concurrent-users` feuern gegen fest
  kodiertes `http://localhost:5000` (falscher Port/Host möglich, POSTs ohne CSRF-Token → 403-Flut, `/api/upload` existiert nicht).
  `/api/security` liegt außerhalb der Admin-IP-Allowlist (SEC-012).
- **Auswirkung:** OOM-Absturz bzw. Ausfall des Produktionsdienstes für alle Nutzer.
- **Ursache:** Last- und Missbrauchstests laufen im selben Prozess wie die Anwendung und sind als Feature in Produktion erreichbar.
- **Fix:** Stress-Test-Router in Produktion nicht registrieren (nur bei `ENABLE_STRESS_TESTS=true` und `NODE_ENV !== 'production'`);
  Lasttests extern (k6/autocannon) gegen eine Staging-Instanz. Mindestens: `isCancelled` in allen Tests prüfen, Speichertest
  entfernen, Allowlist auch auf `/api/security` anwenden.

### [SEC-021] Admin mit `security` sperrt per IP-Ban auch Owner aus
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Quelle:** AUTHZ-STAFF-8
- **Ort:** `server/routes/admin.ts:689-695` (Ziel-Prüfung nur bei `user_id`), `server/middleware/ban-check.ts:76-80`
- **Code:**
  ```ts
  // admin.ts:690 – IP-/Geräte-Bans ohne user_id werden nicht geprüft
  if (body.user_id) { ... if (target.role === "owner") return forbidden(...) }
  // ban-check.ts:78 – gilt für jeden, auch Owner
  if (activeBans.some((b: any) => b.banType === 'ip' && b.ipAddress === ip)) { return res.status(403)... "IP_BANNED" }
  ```
- **Angriff:** Admin mit nur `security`: `POST /api/admin/bans {ban_type:"ip", ip_address:"<Adresse des Owners>", reason:"x"}` → 200;
  der Owner bekommt danach auf jeder Anfrage `403 IP_BANNED` (auch `/api/admin/bans`, kann es von dort nicht aufheben); erst ein
  Owner von anderer Adresse hebt es auf (`s7-settings-allowlist.ts`). Voraussetzung: Angreifer kennt die Adresse (Logs zeigen nur
  maskierte IPs; gemeinsames Büro-/VPN-Netz genügt).
- **Auswirkung:** Umgehung des Owner-Schutzes von `createBan`; Aussperren von Owners/Admins im selben Netz.
- **Ursache:** Owner-Schutz existiert nur für Konto-Bans; IP-/Geräte-Bans treffen jeden Request ohne Rollenprüfung.
- **Fix:** In `ban-check.ts` Owner (und nach SEC-002 höherrangige Staff) von IP-/Geräte-Bans ausnehmen oder IP-/Geräte-Bans
  Owner-vorbehalten; beim Anlegen ablehnen, wenn die Adresse zu einer aktiven Owner-Sitzung gehört.

### [SEC-022] WebSockets bleiben nach Account-Ban, Konto-Löschung, Idle-Timeout offen; IP-Ban und Freeze gelten beim Upgrade nicht
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Quelle:** AUTH-3, LOGIC-INFRA-10
- **Ort:** `server/routes/admin.ts:686-732` (`createBan`), `:304-350` (Löschung), `server/services/bulk-action-service.ts:56-100`,
  `server/services/auto-punishment-engine.ts:184-199`, `server/auth.ts:196-198` (Idle-Timeout), `:294-313` (`deserializeUser`),
  `server/services/websocket.ts:80-86` (Kommentar nennt „ban, deletion“, einziger Aufruf `server/auth.ts:684`),
  Upgrade-Prüfung `server/routes/index.ts:358-371`, Ban-Logik `server/middleware/ban-check.ts`
- **Code:**
  ```ts
  // websocket.ts:80-81 – einziger Aufrufer ist die Passwortänderung (auth.ts:684)
  /** Password change, ban, deletion: close the user's sockets (optionally keeping one session's). */
  export function closeUserSockets(userId: number, reason = "Session ended", exceptSessionId?: string) { … }
  // auth.ts:198 – Idle-Timeout meldet nur die HTTP-Sitzung ab
  return req.logout((err) => next(err));
  // routes/index.ts:366 – Upgrade prüft nur Account-Ban, nicht IP/Gerät/Freeze
  if (!user || currentSession.authStamp !== passwordStamp(user.password) || (await isAccountBanned(user))) return reject('401 Unauthorized');
  ```
- **Angriff:**
  1. (gebannter / gelöschter / abgelaufener Benutzer mit offenem Tab, `t3-session.ts`/`t4-expiry.ts`) Owner bannt Benutzer →
     `GET /api/user` = 401, ein **neuer** Socket wird abgewiesen (401), der bestehende bleibt `readyState 1` und empfängt danach
     `{"type":"notification",…,"type":"new_follower"…}`. Gelöschtes Konto: HTTP 401, Socket offen, empfängt
     `{"type":"new_post","postId":1}`. Idle-Timeout (5 min, `lastSeen` zurückgesetzt): HTTP 401, Socket offen, empfängt
     Benachrichtigungen.
  2. (IP-gebannter bzw. eingefrorener Benutzer, `ws-ban.mts`) `GET /api/user` → 403; WebSocket-Upgrade mit derselben IP und
     Sitzung → `OPEN`, danach Benachrichtigungen (Push mit Akteur und Vorschautext).
  Nicht betroffen ist Rollenentzug: Staff-Ereignisse (`new_report`, private Communities) werden bei jedem Senden gegen die
  DB-Rolle geprüft (`server/routes/reports.ts:73-77`, `server/utils/community-access.ts:143-151`; degradierter Admin erhält nichts).
- **Auswirkung:** Ein gesperrter Benutzer bzw. ein gesperrtes Gerät liest weiter in Echtzeit seine Benachrichtigungen (inkl. bis
  zu 100 Zeichen Vorschau neuer Direktnachrichten, Erwähnungen, Kommentare) und öffentliche Post-IDs, ohne zeitliche Grenze
  (kein Heartbeat, keine Re-Validierung). Ban, IP-/Geräte-Ban und Freeze wirken für diesen Kanal nicht.
- **Ursache:** Ein Socket wird nur beim Upgrade geprüft, und dort nur Session, Passwort-Stempel und Account-Ban, nicht
  `banCheckMiddleware` (IP, `ov_device`, Freeze). Das Schließen hängt an einzelnen Aufrufstellen; nur Logout und
  Passwortänderung tun es.
- **Fix:** Zentral in `server/services/websocket.ts`: die Ban-Prüfung aus `ban-check.ts` als Funktion auslagern und beim Upgrade
  aufrufen; periodische Re-Validierung jedes Sockets (z. B. alle 60 s Ping + Prüfung „Session existiert noch im Store,
  `authStamp` passt, Konto existiert, kein aktiver Account-/IP-/Geräte-Ban, kein Freeze, Idle-/Absolut-Timeout nicht
  überschritten“, siehe SEC-023), bei Fehlschlag `close(4001)`. Zusätzlich sofort `closeUserSockets(userId, "Banned"/"Deleted")`
  in `createBan` (alle Typen), `bulkBanUsers`, Auto-Punishment `freeze`/`temp_ban`/`permanent_ban`, `DELETE /api/admin/users/:id`,
  und `closeSessionSockets(userId, req.sessionID)` im Idle-Timeout sowie wenn `deserializeUser` eine Sitzung verwirft.

### [SEC-023] Keine absolute Sitzungsdauer; eine gestohlene Sitzung kann das Opfer praktisch nicht beenden
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Quelle:** AUTH-4
- **Ort:** `server/routes/index.ts:104-120` (Cookie `maxAge` 24 h, express-session verlängert bei jeder Änderung),
  `server/auth.ts:190-206` (`lastSeen` jede Minute → Sitzung geändert → neues Cookie), `server/services/settings.ts:131`
  (Text „sessions end after 24 hours in any case“, Standard `0` = kein Idle-Timeout), `server/auth.ts:654-663` (Sperre pro Konto)
- **Code:**
  ```ts
  cookie: { ..., maxAge: 1000 * 60 * 60 * 24 } // routes/index.ts:118 – kein Anlegezeitpunkt, keine Obergrenze
  if (typeof s.lastSeen !== "number" || now - s.lastSeen > 60_000) s.lastSeen = now; // auth.ts:201
  const key = String(userId); … if (passwordFailures.isLocked(key)) return res.status(429) // auth.ts:657-661
  ```
- **Angriff:** (Angreifer mit gestohlenem Session-Cookie, `t4-expiry.ts`) Sitzung angelegt (`expire 09:46:17` +1 Tag), nach 65 s
  ein `GET /api/user` → neues `Set-Cookie … Expires=… 09:47:21`, DB-`expire` 09:47:22 → die Sitzung läuft bei einem Request
  pro Tag unbegrenzt. Der einzige Weg, fremde Sitzungen zu beenden, ist die Passwortänderung; der Dieb schickt 5 falsche
  `currentPassword` pro Stunde (Sperre pro Konto; `t8-profile.ts`: nach 5 Fehlversuchen aus wechselnden IPs bekommt auch das
  richtige aktuelle Passwort `429`) und blockiert so die Passwortänderung des Opfers.
- **Auswirkung:** Gestohlene Cookies (Backup der `session`-Tabelle, Malware, geteilter Rechner) bleiben dauerhaft gültig; das
  Opfer kann sie nicht zuverlässig widerrufen. Die Einstellungsbeschreibung täuscht eine 24-h-Grenze vor.
- **Ursache:** Nur gleitende Ablaufzeit, kein Anlegezeitpunkt in der Sitzung, kein „alle Sitzungen abmelden“; die
  Fehlversuchssperre der Passwortänderung gilt pro Konto statt pro Sitzung.
- **Fix:** In `startSession` `s.createdAt = Date.now()` speichern und im Idle-Middleware **und** beim WebSocket-Upgrade/bei der
  Re-Validierung (SEC-022) eine absolute Höchstdauer erzwingen (z. B. 7–30 Tage, Setting); Endpunkt „alle anderen Sitzungen
  beenden“ über einen Sitzungszähler am Benutzer (`users.session_version`, in `deserializeUser` wie `authStamp` geprüft) ohne
  Passwort-Fehlversuchssperre; `passwordFailures` pro `(userId, sessionID)` zählen; Setting-Text korrigieren.

### [SEC-024] Admin-Logs: CSV-Export ohne Schwärzung; Volltext gelöschter und privater Inhalte im Log
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Quelle:** DATA-10
- **Ort:** `server/routes/admin.ts:496-505` (CSV) vs. `:507` (JSON), `server/routes/posts.ts:373-383` (`oldValue: post`),
  `server/routes/comments.ts:66-76` (`newValue: comment`), `:155-165` (`oldValue: comment`)
- **Code:**
  ```ts
  // admin.ts:498-500 – Beschreibung und Ziel roh, während JSON redactText/maskIp anwendet
  l.id, l.createdAt, l.userUsername || …, l.action, l.category,
  [l.targetType, l.targetLabel || l.targetId].filter(Boolean).join(" "), l.description, l.severity, l.status,
  ```
- **Angriff:** (Admin nur mit `logs`, `e5-staff.ts`) Ein Benutzer meldet einen Beitrag mit Grund „contact me at
  reporter.private@example.org …“. `GET /api/admin/logs/export?limit=200` (JSON): `Teilt mit: spam, contact me at [email] f`;
  mit `format=csv`: `…contact me at reporter.private@example.org f`. `GET /api/admin/logs` liefert in `oldValue` von
  `post.delete` den vollständigen Text eines vom Autor gelöschten Beitrags und in `newValue` von `comment.create` den Volltext
  eines Kommentars aus einer privaten Community.
- **Auswirkung:** Die bewusst eingebaute Schwärzung (E-Mails/IPs) lässt sich per CSV umgehen; das Log hält vom Autor gelöschte
  und private Inhalte bis zu 90 Tage (bei Retention 0 unbegrenzt) im Volltext vor.
- **Ursache:** Der CSV-Zweig ruft `redactText` nicht auf; Inhalte werden als `oldValue/newValue` geloggt statt nur IDs.
- **Fix:** CSV-Spalten über dieselbe Funktion wie `toAdminLogRow` bauen (`redactText` für Beschreibung/Ziel); bei
  `post.*`/`comment.*` nur IDs, Kategorie und Länge loggen, keinen Inhalt.

### [SEC-025] Limits und Fehlerzähler nur im Prozessspeicher und nur pro IP
- **Schweregrad:** Low
- **Status:** Bestätigt (Neustart setzt Sperren zurück); Teil Mehr-Instanz-Betrieb: Verdacht (nur eine Instanz im Test)
- **Quelle:** AUTH-8 (Neubewertung ATK-AUTH-2)
- **Ort:** `server/auth.ts:75-119` (`FailureCounter` als `Map`), `server/auth.ts:340-363` und `server/routes/index.ts:125-132`
  (express-rate-limit ohne Store = MemoryStore)
- **Code:**
  ```ts
  class FailureCounter { private readonly entries = new Map<string, { count: number; resetAt: number }>(); … }  // auth.ts:75-76
  const strictAuthLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 5, … }); // auth.ts:357, nur keyGenerator req.ip
  ```
- **Angriff:** `t10-restart.ts`: Konto mit 20 Fehlversuchen gesperrt (`before restart, right password: 429`), Server neu gestartet
  → `after restart, right password: 200`. Mit mehreren Instanzen hinter einem Load Balancer vervielfacht sich jedes Limit mit der
  Instanzzahl (nicht nachgestellt). Registrierung: einzige Bremse sind 5/h pro IP, keine E-Mail-Bestätigung (SEC-026) – mit vielen
  IPs unbegrenzte Wegwerfkonten. Die Annahme von ATK-AUTH-2 („X-Forwarded-For nur von lokalen Proxys“) bleibt im Code richtig
  (`server/index.ts:31-36`), deckt aber verteilte Angreifer und SEC-003 nicht ab.
- **Auswirkung:** Kontosperren, Passwort-Fehlversuchszähler und IP-Limits verschwinden bei jedem Neustart (auch beim automatischen
  Neustart nach 10 Abstürzen/min, `server/index.ts:308-315`) und sind zwischen Instanzen nicht geteilt.
- **Ursache:** Kein gemeinsamer Store für Zähler.
- **Fix:** Einen gemeinsamen Store für alle Limiter und `FailureCounter` (PostgreSQL-Tabelle mit atomarem
  `INSERT … ON CONFLICT … DO UPDATE SET count = count + 1` oder Redis, z. B. `rate-limit-redis`); für die Registrierung
  zusätzlich ein globales Budget mit CAPTCHA ab Schwelle und Konto-Aktivierung erst nach E-Mail-Bestätigung. Gilt auch für die
  Konto-Limiter aus SEC-033.

### [SEC-026] E-Mail-Verifikation und Passwort-Reset existieren nicht (tote Tokens, E-Mail-Wechsel ohne Re-Auth)
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Quelle:** AUTH-5
- **Ort:** `server/auth.ts:31-47`, `:410-414`, `:471-482` (Token erzeugt, nie eingelöst), `server/utils/email.ts:17`,
  `server/services/settings.ts:120`, `server/auth.ts:596-648` (`PATCH /api/profile` E-Mail-Änderung),
  `server/storage/user-storage.ts:319-365` (ungenutzte Einlöse-Funktionen)
- **Code:**
  ```ts
  if (!process.env.SENDGRID_API_KEY) { await storage.verifyUserEmail(user.id); }            // auth.ts:412-414
  const verificationLink = `${process.env.REPLIT_DOMAIN}/verify-email?token=${token}`;     // email.ts:17
  ```
- **Angriff:** (`t5-input.ts`) `GET /api/verify-email?token=…`, `/api/auth/verify-email`, `/api/forgot-password`,
  `/api/reset-password` → alle `404 {"error":"Not found"}`; `GET /verify-email?token=abc` liefert nur die SPA (`text/html`).
  Benutzer mit `emailVerified: 1` ändert per `PATCH /api/profile {email}` ohne Passwort die Adresse → 200, `emailVerified` bleibt 1.
- **Auswirkung:** `emailVerified` sagt nichts aus (ohne SendGrid sofort 1, mit SendGrid nie einlösbar, bleibt bei E-Mail-Wechsel
  erhalten). Es gibt keine Kontowiederherstellung (vergessenes Passwort = Konto verloren; Owner nur über
  `INITIAL_OWNER_RESET_PASSWORD`). Wer eine Sitzung übernommen hat, stellt die Kontakt-Adresse ohne Passwort um – mit einem
  späteren Reset-Flow wird daraus eine Konto-Übernahme.
- **Ursache:** Halb implementierter Verifikationsfluss; E-Mail gilt nicht als sicherheitsrelevantes Feld.
- **Fix:** `GET/POST /api/verify-email` (Token-Hash nachschlagen, `expiresAt` prüfen, Token in derselben Transaktion löschen =
  einmalig, `emailVerified = 1`), Resend-Endpunkt mit Limit; bei E-Mail-Wechsel `currentPassword` verlangen, `emailVerified = 0`
  setzen und neu verifizieren; Passwort-Reset mit eigenem Token-Zweck (≤ 60 min, einmalig, gehasht, neuer `authStamp` beendet
  alle Sitzungen) – oder die toten Teile samt Setting entfernen; `REPLIT_DOMAIN` durch eine konfigurierte `APP_URL` ersetzen.

### [SEC-027] Lücken im Shadow-Ban: versteckte Inhalte über Neben-Routen, Community-Aktionen wirksam, Ban für Betroffene und Dritte erkennbar
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Quelle:** AUTHZ-USER-7, DATA-9
- **Ort:** `server/routes/users.ts:218-228`, `:361-366`; `server/routes/comments.ts:89-95`; `server/routes/reports.ts:37-43`;
  `server/routes/communities.ts:39-105`, `:134-177`, `:415-466`, `:602-656`; `server/storage/message-storage.ts:14-15`, `:114-125`;
  `server/routes/messages.ts:80-87`
- **Code:**
  ```ts
  // users.ts:222-227 – Titel des Posts ohne Shadow-Prüfung des Post-Autors
  const post = await storage.getPost(comment.postId);
  if (post?.communityId && hidden.has(post.communityId)) return null;
  return { ...comment, post: post ? { id: post.id, title: post.title } : null };
  // comments.ts:91-93 – nur der Post wird geprüft, nicht der Autor des Kommentars
  const post = await storage.getPost(comment.postId);
  const access = await canInteractWithPost(req, post);
  // message-storage.ts:15 – zurückgehaltene Nachricht erscheint dem Absender dauerhaft als ungelesen
  const forViewer = <T extends { read: any }>(m: T): T => (Number(m.read) === WITHHELD ? { ...m, read: 0 } : m);
  // users.ts:364 – ungefiltert, während Zähler/Listen Shadow-Konten auslassen
  storage.isFollowing(user.id, viewer.id),
  ```
- **Angriff:**
  1. (Benutzer B) S ist shadow-gebannt; sein Post 5 ist für B 404. A kommentiert Post 5. `GET /api/users/<A>/comments` liefert
     `"post":{"id":5,"title":"SHADOW post title text by S"}`.
  2. (Benutzer B, `probe3`) Ein Kommentar von S fehlt in `GET /api/posts/:id/comments`, aber `POST /api/comments/8/like` → 200
     `{"likes":1}` (S bekommt Karma und eine `like_comment`-Benachrichtigung) und `POST /api/reports {"commentId":8}` → 201;
     nicht existierende IDs → 404 (Existenz-Orakel).
  3. (S) `POST /api/communities` → 201, die Community erscheint für alle in `GET /api/communities`; S lädt B ein (B ist danach
     Mitglied), bannt A aus seiner Community, und seine Beitrittsanfrage an P1 erscheint in `GET /api/communities/2/requests` des Owners.
  4. (S erkennt den Ban, `e2-shadow.ts`) `carol` (shadow-gebannt) und `dan` schreiben `bob` (gegenseitiges Folgen); `bob` öffnet
     beide Chats; `dan` sieht seine Nachricht mit `read: 1`, `carol` ihre dauerhaft mit `read: 0`.
  5. (Dritte erkennen den Ban, `e7-shadow-follow.ts`) `carol` folgt `dan`. Auf `carol`s Profil sieht `dan` `isFollowingBack: true`,
     in `GET /api/followers` und im Follower-Zähler fehlt `carol`, und es kommt keine Benachrichtigung.
- **Auswirkung:** Der Shadow-Ban verbirgt nicht alles, was er verbergen soll; Inhalte und Wirkungen eines shadow-gebannten
  Kontos erreichen andere Nutzer, und der Ban ist per API für den Betroffenen zuverlässig (Lesestatus ist in jeder Antwort,
  wenn auch nicht in der UI) und für Dritte an Inkonsistenzen erkennbar. Kein Zugriff auf fremde private Daten.
- **Ursache:** Die zentrale Regel aus `server/utils/community-access.ts` (`filterVisibleComments`, `canViewPost`,
  `filterShadowHidden`, `visibleAccount`) wird an diesen Stellen nicht verwendet; Community-Routen kennen den Shadow-Ban gar
  nicht; der Lesestatus des Empfängers wird an den Absender ausgeliefert.
- **Fix:** Alle genannten Stellen über die zentrale Shadow-Regel führen: `/:username/comments` über `filterVisibleComments`;
  in `comments.ts` (Like) und `reports.ts` (`commentId`) den Kommentar-Autor gegen `filterShadowHidden` prüfen (404);
  `isFollowingBack` mit `visibleAccount` berechnen; `read` nur für empfangene Nachrichten ausliefern; für shadow-gebannte Akteure
  Community-Anlage und -Moderationsaktionen ablehnen oder nur für sie selbst sichtbar machen und ihre Beitrittsanfragen in der
  Anfrageliste ausblenden. SQLite-Modus siehe SEC-018.

### [SEC-028] Gelöschte Inhalte bleiben in Benachrichtigungs-Vorschauen; „Löschen“ von Benachrichtigungen archiviert nur
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Quelle:** DATA-7
- **Ort:** `server/storage/content-storage.ts:253-277`, `:354-366` (keine Benachrichtigungen), `server/routes/admin.ts:321-323`
  (nur `user_id`, nicht `actor_id`), `server/storage/notification-storage.ts:261-277`, `server/routes/messages.ts:51-57`
- **Code:**
  ```ts
  // admin.ts:322-323 – Benachrichtigungen, die das gelöschte Konto ausgelöst hat, bleiben
  await tx.delete(sql`notifications` as any).where(sql`user_id = ${userId}`);
  await tx.delete(sql`messages` as any).where(or(sql`sender_id = ${userId}`, sql`receiver_id = ${userId}`));
  // notification-storage.ts:276 – "Alle löschen" setzt nur archived = 1
  await db.update(notifications).set({ archived: 1 }).where(eq(notifications.userId, userId));
  ```
- **Angriff:** (Empfänger, `e4-deletion.ts`) `zed` kommentiert bei `yul` und schreibt ihm eine DM. `zed` löscht den Kommentar
  (204) → `yul` sieht in `GET /api/notifications` weiter `preview: "zed comment …"`. Admin löscht `zed` (Nachrichten beider Seiten
  werden gelöscht) → `yul` sieht weiter `new_message` mit `preview: "zed private dm …"` und `comment_post` mit dem gelöschten
  Kommentar. Ebenso blieb die `@eve`-Vorschau nach Löschung des privaten Beitrags (`e3`).
- **Auswirkung:** Gelöschte Kommentare, per Report entfernte Inhalte und DMs gelöschter Konten bleiben (100 Zeichen) dauerhaft
  gespeichert und sichtbar; vom Benutzer „gelöschte“ Benachrichtigungen bleiben unbegrenzt in der Datenbank.
- **Ursache:** Löschpfade für Beiträge/Kommentare/Konten berücksichtigen `notifications.post_id/comment_id/actor_id` nicht.
- **Fix:** In `deletePost`/`deleteComment` (beide DB-Zweige) Benachrichtigungen mit dieser `post_id`/`comment_id` löschen oder
  `preview` leeren; in der Kontolöschung zusätzlich `actor_id = id` behandeln (löschen oder `preview`/`actor_id` leeren);
  archivierte Benachrichtigungen per Retention (SEC-039) endgültig löschen.

### [SEC-029] Kontolöschung: personenbezogene Log-Zeilen überleben (Warteschlangen-Race, Namen in Beschreibungen)
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Quelle:** DATA-6
- **Ort:** `server/services/activity-logger.ts:37-71` (Warteschlange, Flush nach 2 s), `server/routes/admin.ts:320-361`,
  `server/db-maintenance/account-data.ts:53-61`, z. B. `server/routes/users.ts:88`, `server/routes/posts.ts:441`, `server/routes/comments.ts:119`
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
- **Angriff:** (Admin mit `logs`; Datenbestand, `e4b-deletion-logs.ts`) `quinn` erstellt einen Beitrag, unmittelbar danach löscht ein
  Admin das Konto. Danach in `activity_logs`: Zeile `post.create` mit `user_id`, `user_username`, `user_email`, `ip_address`,
  `user_agent` des gelöschten Kontos (gleicher Zeitstempel wie die Lösch-Zeile → nach dem Purge eingefügt); Zeile von `rory`
  „Folgt nun User <quinn>“; die Lösch-Zeile selbst mit `target_label = <quinn>`. Im ersten Lauf (`e4-deletion.ts`) blieben so 7 Zeilen
  des gelöschten Kontos inkl. E-Mail, IP, User-Agent.
- **Auswirkung:** E-Mail, IP, User-Agent und Name gelöschter Konten bleiben bis zur Retention (Standard 90 Tage, `0` = nie)
  gespeichert und für Admins mit `logs` sichtbar (Name, maskierte IP); die Löschzusage von `account-data.ts` gilt nicht vollständig.
- **Ursache:** Der In-Memory-Puffer wird vor dem Purge nicht geleert/gefiltert; Beschreibungen enthalten Klartextnamen.
- **Fix:** Vor `purgeAccountData` den Puffer flushen und danach Einträge mit `userId === id` verwerfen (oder Purge nach dem Flush
  wiederholen); in Beschreibungen keine Namen, sondern `targetType/targetId` speichern und Namen erst bei der Anzeige auflösen;
  `user_email` nicht in `activity_logs` schreiben (siehe SEC-039).

### [SEC-030] Profilbild-Felder akzeptieren jede Datei unter `/uploads/` (fremde, private, Videos, nicht existierende); Admin-Felder Freitext
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Quelle:** AUTHZ-USER-6, INPUT-7
- **Ort:** `server/auth.ts:628-637` (Prüfung `:633`); `shared/schema.ts:642-644` (`PATCH /api/admin/users/:id`)
- **Code:**
  ```ts
  // auth.ts:633
  if (typeof value !== "string" || !/^\/uploads\/[\w.-]+$/.test(value) || value.includes("..")) { return res.status(400).json({ error: "Invalid image URL", field }); }
  // shared/schema.ts:642-644 – Admin
  avatarUrl: reqOptionalText(2048), profilePictureUrl: reqOptionalText(2048), coverUrl: reqOptionalText(2048),
  ```
- **Angriff:**
  1. (Benutzer B, `probe.mts`) `PATCH /api/profile {"avatarUrl":"/uploads/1797932712963-211503898.png"}` (Bild aus einem Post der
     privaten Community P1, in der B nicht Mitglied ist) → 200; das öffentliche Profil (`GET /api/users/ub_…`, anonym) zeigt es als Avatar.
  2. `PATCH /api/profile {"coverUrl":"/uploads/theme-bg-u2-…png"}` (Theme-Hintergrund von A) → 200.
  3. (`t1-uploads.ts`) `avatarUrl` auf das Video von Benutzer A (`/uploads/<A>.mp4`) → 200; `coverUrl` `/uploads/does-not-exist-yet.png` → 200.
  4. Admins mit `users` dürfen beliebigen Text (z. B. `/api/...`-Pfade) als Bild-URL setzen, der bei jedem Betrachter als
     `<img src>` mit dessen Cookies (same-origin GET) geladen wird.
- **Auswirkung:** Übernahme fremder hochgeladener Bilder als eigenes Profilbild (Identitätsvortäuschung ohne Neu-Upload,
  private Community-Medien bei bekanntem Namen auf einer öffentlichen Seite, zusammen mit SEC-009), kaputte/gesteuerte
  Bild-Requests. Kein Skriptausführungspfad (React, `img src`, CSP `img-src 'self' data: blob:`), kein Zugriff über die Datei hinaus.
- **Ursache:** Es wird nur das Pfadmuster geprüft, nicht Herkunft, Eigentümer, Typ oder Existenz der Datei.
- **Fix:** Nur Dateien zulassen, die `POST /api/profile-upload` für **diesen** Benutzer erzeugt hat: Besitzer im Namen kodieren
  (wie `theme-bg-u<userId>-…`, `server/routes/themes.ts:21,138`) oder Upload-Tabelle; Muster auf
  `^/uploads/profile-u<id>-\d+-\d+\.webp$` einschränken und Existenz prüfen; dieselbe Regel für `PATCH /api/admin/users/:id`
  (`adminUpdateUserSchema`).

### [SEC-031] Community-Moderatoren heben Bans des Community-Owners auf
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Quelle:** AUTHZ-USER-9
- **Ort:** `server/routes/communities.ts:658-669`
- **Code:**
  ```ts
  const member = await storage.getCommunityMember(communityId, currentUserId);
  if (!member || (member.role !== "owner" && member.role !== "moderator")) return fail(res, 403, "Unauthorized");
  await storage.unbanUserFromCommunity(communityId, targetUserId);
  ```
- **Angriff:** (Moderator MOD1 von C1) Owner M bannt CB aus C1; MOD1 ruft `DELETE /api/communities/1/ban/12` → 200; CB kann wieder beitreten.
- **Auswirkung:** Die Hierarchie, die für Kick/Ban gilt („Moderatoren nicht gegen Moderatoren“, `:331-334`, `:628-631`), fehlt beim
  Entbannen; ein Moderator macht Entscheidungen des Owners still rückgängig (z. B. einen Komplizen zurückholen).
- **Ursache:** `community_bans` speichert nicht, wer gebannt hat; die Route prüft nur „Mod oder Owner“.
- **Fix:** `banned_by` speichern; Entbannen durch Moderatoren nur für eigene Bans bzw. Bans durch Moderatoren, Owner-Bans nur durch Owner.

### [SEC-032] Karma-Farming über Selbst-Likes; Löschen nimmt Karma nicht zurück
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Quelle:** LOGIC-INFRA-7
- **Ort:** `server/routes/comments.ts:102-103`, `server/routes/posts.ts:434-435`, `server/storage/content-storage.ts:253-277`
  (`deletePost` ohne Karma-Korrektur), `server/routes/communities.ts:46-52` (Schwelle 200)
- **Code:**
  ```ts
  const karmaTarget = viewerIsShadowBanned(req) ? null : commentAuthor?.id ?? null;   // comments.ts:102, auch wenn Autor == Liker
  ```
- **Angriff:** (neuer Benutzer, `karma.mts`) eigenen Post liken (+1), 210× Kommentar schreiben + eigenen Kommentar liken (Kommentare
  haben keinen Cooldown), dann den Post löschen:
  ```
  start karma 0 → after liking OWN post: 1 → after 210 self-liked comments (4572 ms): 211
  DELETE own post 204 -> karma 211 (Kommentare und Likes gelöscht, Karma bleibt)
  create community (needs karma 200): 201
  ```
- **Auswirkung:** Die Karma-Schwelle für das Anlegen von Communities ist in Sekunden umgangen (Voraussetzung für SEC-015/SEC-016
  als Community-Owner); Karma (öffentlich im Profil) ist frei manipulierbar, Spuren lassen sich durch Löschen beseitigen. Ebenso
  bleibt Karma aus fremden Likes nach Löschung des Posts bzw. nach Report-Auflösung (`server/routes/reports.ts:120-126` → `deletePost`).
- **Ursache:** Kein Ausschluss des Autors bei Karma-Gutschrift; `deletePost` löscht Likes und Kommentare ohne Karma-Rückbuchung
  (nur `DELETE /api/comments/:id` bucht zurück, nicht atomar).
- **Fix:** In `togglePostReaction`/`toggleCommentLike` bei `userId === authorId` kein Karma; Karma-Rückbuchung für Post-,
  Kommentar- und Like-Löschung in derselben Transaktion wie das Löschen (`deletePost`, `deleteComment`).

### [SEC-033] Keine Inhalts-Limits pro Konto für Kommentare, Nachrichten, Tickets, Follows
- **Schweregrad:** Low
- **Status:** Bestätigt (420 Schreib-Requests in 4,6 s in `karma.mts` ohne 429)
- **Quelle:** LOGIC-INFRA-16
- **Ort:** `server/routes/comments.ts:21`, `server/routes/messages.ts:18`, `server/routes/tickets.ts:122`, `:214`,
  `server/routes/users.ts:54`, `server/routes/reports.ts:28`, `server/routes/communities.ts:39`; einziges Limit
  `server/routes/index.ts:125-132` (1000/15 min/IP, In-Memory)
- **Code:** – (fehlende Limiter; einziges Limit ist `apiLimiter`, `server/routes/index.ts:125-132`)
- **Angriff:** Ein Konto sendet hunderte Kommentare/DMs/Tickets/Follows pro Minute (420 Schreib-Requests in 4,6 s ohne 429).
- **Auswirkung:** Kommentar-, Ticket- und Benachrichtigungs-Spam (mit SEC-034 an beliebig viele Nutzer); die Anomalie-Erkennung
  (`spam_content`, 25 in 5 min) führt bei neuen Konten nur zu einer Warnung. Mit SEC-003 ist auch das IP-Limit umgehbar; Limiter
  sind prozesslokal (SEC-025).
- **Ursache:** Es gibt nur ein globales Request-Limit pro IP, keine Limits pro Konto und Inhaltstyp.
- **Fix:** Zentrale Limiter pro **Konto** (nicht IP) für schreibende Inhalts-Routen (z. B. Kommentare 10/min, DMs 30/min,
  Tickets 5/h, Follows 60/h, Uploads siehe SEC-007) mit gemeinsamem Store (Postgres/Redis, SEC-025).

### [SEC-034] Unbegrenzte Anzahl Erwähnungen: tausende DB-Abfragen und Massenbenachrichtigung pro Beitrag
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Quelle:** INPUT-5, LOGIC-INFRA-9 (Teil b; Teil a → SEC-010)
- **Ort:** `server/services/notification-service.ts:83-108`; Aufrufe `server/routes/posts.ts:225`, `server/routes/comments.ts:54-57`
- **Code:**
  ```ts
  const matches = content.matchAll(mentionRegex);              // notification-service.ts:85
  for (const match of matches) {                               // :88
    const user = await storage.getUserByUsername(username);    // :91 – eine Abfrage pro Treffer, nacheinander
  ```
- **Angriff:** (angemeldeter Benutzer, `t3-mentions.ts`, `t3b-mentions-pool.ts`, `mention.mts`)
  - Kommentar (10 000 Zeichen) mit 2 260 Erwähnungen nicht existierender Namen: **1 818 ms** statt 12 ms; 20 solche Kommentare
    parallel: 7,8 s, anonyme `GET /api/posts`-Latenz steigt von 16 ms auf 30–52 ms.
  - Ein Kommentar mit 25 echten Benutzernamen: alle 25 erhalten eine Benachrichtigung (`@a @b @c …`: 6 von 6 in `mention.mts`); bei
    ~12 Zeichen pro Name sind ~800 Empfänger pro Kommentar möglich (Namen liefert `GET /api/search`).
- **Auswirkung:** Abfrage-Verstärkung (~190 Abfragen pro KB Text) und Benachrichtigungs-Spam an viele Nutzer mit einer Aktion; Posts
  (20 000 Zeichen + Titel) verdoppeln den Effekt.
- **Ursache:** Keine Obergrenze und keine Deduplizierung der Namen vor der Datenbankabfrage; Abfragen einzeln statt gesammelt.
- **Fix:** In `notifyMentions` Namen deduplizieren, auf z. B. 10 Erwähnungen pro Beitrag begrenzen (Rest ignorieren), eine Abfrage
  `WHERE lower(username) IN (...)` statt Schleife; optional Limiter für Erwähnungs-Benachrichtigungen pro Absender (SEC-033). Die
  Sichtbarkeitsprüfung derselben Funktion regelt SEC-010.

### [SEC-035] Race Conditions ohne Unique-Index oder Sperre (Follows, Beitrittsanfragen, Ticket-Status, Bans)
- **Schweregrad:** Low
- **Status:** Bestätigt (`race.mts`, je 20 parallele Requests desselben Benutzers)
- **Quelle:** LOGIC-INFRA-8
- **Ort:** Follow `server/routes/users.ts:68-83`, `server/storage/user-storage.ts:400-403`, `migrations/0004_hot_indexes.sql:49`;
  Beitrittsanfrage `server/routes/communities.ts:149-177`, `server/storage/community-storage.ts:413-421`; Ticket-Status
  `server/services/ticket-service.ts:214-246`; Bans `server/routes/admin.ts:675-732`
- **Code:** – (Prüfen-dann-Schreiben: `isFollowing` dann `followUser(...).onConflictDoNothing()` ohne passenden Unique-Index,
  `user-storage.ts:400-403`; vorhanden nur `followers_follower_following_idx`, `migrations/0004_hot_indexes.sql:49`)
- **Angriff:** Benutzer sendet dieselbe Aktion parallel:
  - Follow: `200×19`, **19 Zeilen**, **19 `new_follower`-Benachrichtigungen**, `GET /api/followers` listet A 19-mal.
  - Beitrittsanfrage private Community (kein Unique-Index auf `community_join_requests`): **18 Anfragen**, **18 Benachrichtigungen** an jeden Owner/Moderator.
  - Ticket-Status (Owner, 6 parallele PATCH; liest `current`, schreibt später): Historie `open>in_progress, open>on_hold, open>resolved,
    on_hold>closed, closed>in_progress` (verlorene Updates, widersprüchliche Historie). Eigener Ticket-Abschluss 10× parallel:
    5 Historien-Einträge, 5 System-Kommentare.
  - Bans: 10 parallele `POST /api/admin/bans` (gleicher Nutzer/Typ) → 10 aktive Zeilen.
  - Anomalie-Dedup/Regel-Cooldown: siehe SEC-001.
- **Auswirkung:** Benachrichtigungs-Spam (Follow, Beitrittsanfragen), verfälschte Listen/Zähler, inkonsistente Ticket-Historie
  (Moderator-Performance-Kennzahlen nutzen sie).
- **Ursache:** Prüfen-dann-Schreiben ohne DB-Constraint bzw. Sperre; `onConflictDoNothing()` ohne passenden Unique-Index ist wirkungslos.
- **Fix:** Unique-Indizes `followers(follower_id, following_id)`, partiell `community_join_requests(community_id, user_id) WHERE status='pending'`;
  Benachrichtigung nur bei tatsächlich eingefügter Zeile (`returning()`); Ticket-Update als bedingtes `UPDATE … WHERE status = <alter Status>`
  bzw. `SELECT … FOR UPDATE` in einer Transaktion; partieller Unique-Index auf aktive Bans je `(ban_type, user_id)`.

### [SEC-036] Login eines gesperrten Kontos verrät, dass das Passwort stimmt
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Quelle:** AUTH-6
- **Ort:** `server/auth.ts:236-268`
- **Code:**
  ```ts
  const { isValid, needsRehash } = await verifyPassword(password, user.password);                    // auth.ts:236
  if (!isValid) { …; return done(null, false, { message: "Invalid username or password" }); }       // :237-254
  if (await isAccountBanned(user)) { …; return done(null, false, { message: "Your account has been banned. Please contact support." }); }  // :258-267
  ```
- **Angriff:** (anonym, `t3-session.ts`) gesperrtes Konto, richtiges Passwort → `401 Your account has been banned…`, falsches →
  `401 Invalid username or password`.
- **Auswirkung:** Für gesperrte Konten wird jede Passwort-Rate-Runde zum Orakel („richtig geraten“); das gefundene Passwort lässt
  sich bei Wiederverwendung auf anderen Diensten nutzen und nach einem Unban direkt hier.
- **Ursache:** Der Ban-Hinweis wird erst nach erfolgreicher Passwortprüfung, aber anders als der Fehlerfall beantwortet.
- **Fix:** Gesperrten Konten dieselbe generische Antwort geben und den Ban-Hinweis nur Browsern zeigen, deren `ov_device`-Cookie
  sich früher erfolgreich bei diesem Konto angemeldet hat (oder per E-Mail mitteilen); Fehlversuche dabei weiter zählen.

### [SEC-037] Registrierung verrät, ob eine E-Mail-Adresse ein Konto hat
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Quelle:** AUTH-7 (Neubewertung ATK-AUTH-16)
- **Ort:** `server/auth.ts:380-383`, `:395-396`; zusätzlich `server/auth.ts:616-625` (Profil, 5/h pro Konto)
- **Code:**
  ```ts
  const existingEmail = await storage.getUserByEmail(data.email);           // auth.ts:380
  if (existingEmail) return res.status(400).send("Email already registered"); // :381-382
  ```
- **Angriff:** (anonym, `t5-input.ts`) `POST /api/register` mit fremder, vorhandener Adresse → `400 Email already registered`.
- **Auswirkung:** Prüfen, ob eine bestimmte Person (E-Mail) Mitglied ist; E-Mail-Listen für gezieltes Phishing/Stuffing filtern.
  Gebremst nur durch 5 Registrierungen/h/IP (bei mehreren IPs skalierbar, SEC-025). Die frühere Begründung („Benutzernamen sind
  über Profile ohnehin sichtbar“) trägt für Benutzernamen, nicht für E-Mail-Adressen, die sonst nirgends öffentlich sind
  (`server/utils/public-user.ts:6-9`).
- **Ursache:** Spezifische Fehlermeldung für belegte E-Mail-Adressen.
- **Fix:** Für E-Mail-Konflikte dieselbe Antwort wie bei Erfolg („angelegt, bitte E-Mail bestätigen“) und dem Inhaber eine
  Hinweis-Mail schicken – setzt SEC-026 voraus; bis dahin mindestens ein eigenes, globales und pro-IP enges Limit für diese Antwort.

### [SEC-038] Name, Beschreibung, Bild und Gründer privater Communities für jeden abrufbar
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Quelle:** AUTHZ-USER-8
- **Ort:** `server/routes/communities.ts:29-37`, `:107-132`
- **Code:**
  ```ts
  router.get("/", async (req, res) => { const communities = await storage.getCommunities(); res.json(communities); });   // :29
  router.get("/:slug", async (req, res) => { ... res.json({ ...community, memberInfo, requestStatus }); });             // :107, :127
  ```
- **Angriff:** (anonym) `GET /api/communities` listet P1 mit `isPrivate:1`, `name`, `description`, `imageUrl`, `creatorId`;
  `GET /api/communities/privc-…` → 200 mit denselben Feldern.
- **Auswirkung:** Existenz, Thema und Gründer privater Gruppen sind öffentlich (z. B. Selbsthilfe- oder Organisationsgruppen).
  Inhalte, Mitglieder und Posts bleiben geschützt.
- **Ursache:** Keine Sichtbarkeitsregel für Community-Metadaten.
- **Fix:** Bewusste Produktentscheidung treffen; falls privat = unsichtbar: Liste mit `hiddenCommunityIds(req.user)` filtern und das
  Detail für Nicht-Mitglieder auf `{id, name, slug, isPrivate, requestStatus}` reduzieren (ohne `description`, `creatorId`) bzw. per Option „versteckt“.

### [SEC-039] Speicherfristen: Retention deckt viele personenbezogene Tabellen und Dateien nicht ab
- **Schweregrad:** Low
- **Status:** Bestätigt (Code + DB-Abfragen)
- **Quelle:** DATA-12
- **Ort:** `server/db-maintenance/retention.ts:46-63`, `server/services/activity-logger.ts:84`, `:166`, `server/services/metrics-service.ts:10-36`,
  `server/storage/notification-storage.ts:261-277`, `server/storage/support-storage.ts:158-169`, `:303-320`, `server/logger/index.ts:141-191`
- **Code:**
  ```ts
  // retention.ts:50-62 – alles, was gelöscht wird
  DELETE FROM "activity_logs" … ; DELETE FROM "anomaly_events" … ;
  DELETE FROM "session" WHERE "expire" < now(); DELETE FROM "verification_tokens" WHERE "expires_at" < …
  ```
- **Angriff:** (Datenbestand) Nicht von der Retention erfasst: `notifications` (inkl. archivierter, mit DM-/Kommentar-Auszügen),
  soft-gelöschte `tickets`/`ticket_comments` (`deleted_at`), `bans` mit IP und Geräte-ID (auch abgelaufene), `bulk_action_logs`,
  `auto_punishment_executions`, `alert_history`, `system_metrics` (pro API-Request eine Zeile; 88 Zeilen nach wenigen Minuten;
  `endpoint` nur App-Pfade), Upload-Dateien (SEC-009), Logdateien (`logs/*.log`: Rotation nur nach Größe, 5 alte Dateien je Name,
  kein Alterslimit; enthalten IPs, Benutzernamen, User-Agents). Zusätzlich speichert jede `logFromRequest`-Zeile `user_email`
  (`activity-logger.ts:166`), obwohl keine Admin-Ansicht sie nutzt.
- **Auswirkung:** Personenbezogene Daten (IPs, Geräte-IDs, Nachrichtenauszüge, E-Mails) werden ohne Frist gehalten; `system_metrics`
  wächst unbegrenzt (Speicher/Performance).
- **Ursache:** Der Retention-Job kennt nur vier Tabellen.
- **Fix:** Retention zentral um die genannten Tabellen erweitern (archivierte Benachrichtigungen, abgelaufene/aufgehobene Bans nach
  Frist ohne IP/Geräte-ID, soft-gelöschte Tickets, `system_metrics` aggregieren/löschen, Bulk-/Execution-Logs, verwaiste
  Upload-Dateien); Logdateien zusätzlich nach Alter löschen; `user_email` nicht mehr in `activity_logs` schreiben.

### [SEC-040] SQLite-Modus: Sitzungen gelöschter Konten bleiben; Löschung ohne Transaktion meldet 500
- **Schweregrad:** Low
- **Status:** Bestätigt (SQLite-Modus)
- **Quelle:** DATA-8 (ATTACK_SURFACE Nr. 26)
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
- **Angriff:** (Datenbestand, `e9b-sqlite-session.ts`) SQLite-Server, `DELETE /api/admin/users/<id>` → **500**, Server-Log
  `"Transaction function cannot return a promise"`; trotzdem ist die `users`-Zeile weg (Löschung lief ohne Transaktion weiter), die
  Session-Zeile mit `passport.user = <gelöschte id>` liegt weiter in `sessions` bis zum Ablauf (24 h). Die Sitzung ist nicht mehr
  nutzbar (`deserializeUser` findet den Benutzer nicht; `AUTOINCREMENT`, `server/db.ts:153`, verhindert ID-Wiederverwendung).
- **Auswirkung:** Personenbezogene Sitzungsdaten bis 24 h nach der Löschung; die nicht-atomare Löschung kann bei einem Fehler halb
  gelöschte Konten hinterlassen, und der Admin sieht „fehlgeschlagen“, obwohl gelöscht wurde.
- **Ursache:** SQLite-Zweig im Purge ausgelassen; asynchrone Transaktion mit dem synchronen SQLite-Treiber.
- **Fix:** Für SQLite `DELETE FROM sessions WHERE json_extract(sess, '$.passport.user') = ?`; Kontolöschung für SQLite als synchrone
  Transaktion (z. B. `sqlite.transaction(() => …)()` mit den Storage-Aufrufen).

### [SEC-041] Ohne `NODE_ENV` Stacktraces mit absoluten Pfaden
- **Schweregrad:** Low
- **Status:** Bestätigt (zweite Instanz ohne `NODE_ENV`, danach beendet)
- **Quelle:** LOGIC-INFRA-11
- **Ort:** `server/index.ts:244-252` (`globalErrorHandler` vor `serveStatic` registriert), `server/vite.ts:139-153`,
  `DEPLOYMENT.md:348-349` (`pm2 start dist/index.js` ohne `NODE_ENV`)
- **Code:** `app.use(globalErrorHandler);` (`server/index.ts:244`) steht vor der Client-Auslieferung (`server/index.ts:248-252`).
- **Angriff:** (anonym) `GET /assets/%E0%A4%A`
  ```
  NODE_ENV=production: 400 "<pre>Bad Request</pre>"
  NODE_ENV ungesetzt:   400 "<pre>URIError: Failed to decode param … at decode_param (…/node_modules/express/lib/router/layer.js:172:12) …"
  ```
- **Auswirkung:** Offenlegung von Installationspfad, Modulversionen und Stack; der Logger läuft im Debug-Modus. Der in
  `DEPLOYMENT.md` empfohlene PM2-Start setzt kein `NODE_ENV`, `.env.example` auch nicht.
- **Ursache:** Fehler aus `serveStatic`/SPA-Fallback erreichen nur Express' Standard-Handler, der außerhalb von `production` Stacktraces ausgibt.
- **Fix:** `globalErrorHandler` als letzte Middleware **nach** `serveStatic`/`setupVite` registrieren; `NODE_ENV=production` in
  `.env.example` und im PM2-Beispiel (`pm2 start … --env production` bzw. `ecosystem`-Datei) setzen.

### [SEC-042] Kein HSTS in App und Beispiel-Proxy-Konfiguration
- **Schweregrad:** Low
- **Status:** Bestätigt (Antwort-Header von `/`, `/api/*`, `/uploads/*` ohne `Strict-Transport-Security`)
- **Quelle:** LOGIC-INFRA-13
- **Ort:** `server/index.ts:65` (`hsts: false`), `DEPLOYMENT.md:272-291`, `:380-398` (Nginx-Beispiele ohne HSTS), `docker-compose.yml:91`
- **Code:** `hsts: false,` (`server/index.ts:65`)
- **Angriff:** Netzwerk-Angreifer (z. B. öffentliches WLAN) führt beim ersten Besuch bzw. nach Ablauf ein SSL-Stripping durch.
- **Auswirkung:** SSL-Stripping möglich; das Session-Cookie ist bei `REQUIRE_HTTPS=false` (Compose-Standard) nur „auto“-secure.
- **Ursache:** HSTS wird dem Proxy überlassen, die mitgelieferten Proxy-Beispiele setzen es nicht.
- **Fix:** `hsts: { maxAge: 31536000, includeSubDomains: true }` aktivieren, wenn `REQUIRE_HTTPS=true`, und
  `add_header Strict-Transport-Security … always;` in die Nginx-Beispiele.

### [SEC-043] Benutzernamen kollidieren mit festen Pfaden unter `/api/users/…`
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Quelle:** AUTHZ-USER-10
- **Ort:** `server/routes/users.ts:134`, `:145`, `:307`, `:317`, `:328` vor `:340`; `shared/validation.ts:14`; `server/auth.ts:130-133`
- **Code:**
  ```ts
  router.get("/followers", isAuthenticated, ...);   // users.ts:134, vor
  router.get("/:username", usersMountOnly, ...);    // users.ts:340 registriert
  export const usernameField = z.string().trim().min(3).max(30).regex(/^[a-zA-Z0-9_.-]+$/, ...);  // validation.ts:14
  ```
- **Angriff:** (anonym registriert) `POST /api/register` mit `followers`, `search`, `communities` → je 201. Danach liefert
  `GET /api/users/followers` die Follower des **Aufrufers** (anonym 401), `/api/users/search` → `[]`, `/api/users/communities` die
  Communities des Aufrufers; das Profil dieser Konten ist über die Profilseite (`client/src/pages/profile/user-profile.tsx:27`)
  nicht erreichbar (Express-Routing ist zudem case-insensitiv, `FOLLOWERS` trifft dieselbe Route).
- **Auswirkung:** Kaputte bzw. irreführende Profilseiten; ein Konto kann sich so dem Profil-Aufruf (und damit z. B. der
  Moderation über die Profilseite) entziehen. Kein Fremddaten-Leck.
- **Ursache:** Benutzernamen teilen sich den Namensraum mit festen Unterpfaden; keine Reservierungsliste.
- **Fix:** Reservierte Namen (`followers`, `following`, `search`, `communities`, `moderated-communities`, `follow`, `profile-upload`,
  `themes`, … case-insensitiv) in `usernameField`/`isReservedUsername` sperren und bestehende Konten umbenennen; oder Profile unter
  eindeutigem Präfix (`/api/users/by-name/:username`) ausliefern.

### [SEC-044] Eingecheckte Upload-Datei trotz `.gitignore`
- **Schweregrad:** Low
- **Status:** Bestätigt (`git ls-files uploads` → `uploads/1768573333039-416129528.png`, Commit `d170e95`)
- **Quelle:** LOGIC-INFRA-19
- **Ort:** `uploads/1768573333039-416129528.png`, `.gitignore:130`
- **Code:** – (Repository-Inhalt; `.gitignore:130` enthält `uploads/`)
- **Angriff:** – (kein Angriff; Konfigurationsfehler)
- **Auswirkung:** Gering: ein harmloser Spiel-Screenshot (PNG 589×653, nur Chunks IHDR/sRGB/gAMA/pHYs/IDAT/IEND, keine Metadaten,
  nichts nach IEND). Das Muster ist riskant: `.gitignore` greift für schon verfolgte Dateien nicht; beim lokalen Start wird die
  Datei unter `/uploads/` ausgeliefert. Nicht im Docker-Image (`.dockerignore:18`).
- **Ursache:** Datei wurde vor dem `.gitignore`-Eintrag verfolgt.
- **Fix:** `git rm --cached uploads/1768573333039-416129528.png`; CI-Prüfung, dass `git ls-files uploads logs` leer ist.

### [SEC-045] Ban-Check „fail-open“ und DB-Abfrage für jede statische Datei
- **Schweregrad:** Low
- **Status:** Verdacht (aus dem Code; DB-Fehler nicht injiziert)
- **Quelle:** LOGIC-INFRA-15
- **Ort:** `server/middleware/ban-check.ts:60-74`, `:125-128`, `server/routes/index.ts:132`, `:146`
- **Code:**
  ```ts
  } catch (error) { logger.error('security', "[BanCheck] ban lookup failed", error); next(); }   // ban-check.ts:125-128
  ```
- **Angriff:** (a) Bei DB-Fehlern/Timeouts (z. B. unter Last, `statement_timeout` 15 s) passieren gebannte Clients. (b) Anonyme
  Lastverstärkung: jeder Request, auch `/assets/*`, `/locales/*`, `/` (ohne `apiLimiter`, der nur für `/api` gilt), löst eine
  Ban-Abfrage auf dem Pool (10 Verbindungen) aus.
- **Auswirkung:** IP-/Geräte-/Account-Bans wirken unter Fehlerbedingungen nicht; Pool-Erschöpfung durch statische Requests begünstigt genau diese Fehler.
- **Ursache:** Fail-open-Fehlerbehandlung; Ban-Prüfung pro Request ohne Cache und vor statischen Dateien.
- **Fix:** Bei Fehlern für schreibende/authentifizierte Requests 503 statt `next()`; aktive Bans im Speicher cachen (kurze TTL) statt pro
  Request zu fragen; statische Dateien vor dem Ban-Check ausliefern oder ebenfalls limitieren. (Gleiches fail-open-Muster der
  Allowlist: SEC-012.)

### [SEC-046] Auto-Punishment halb verdrahtet (`ip_ban`/`hardware_ban` wirkungslos, aber als Erfolg gebucht)
- **Schweregrad:** Low
- **Status:** Verdacht (aus dem Code)
- **Quelle:** LOGIC-INFRA-12
- **Ort:** `server/services/anomaly-detector.ts:331-337` (kein `ipAddress`/`deviceFingerprint` übergeben),
  `server/services/auto-punishment-engine.ts:147-219` (kein `case 'hardware_ban'`), `:202-218` (`ip_ban` nur mit IP),
  `:221-225`, `:236-247` (Anomalie trotzdem `resolved`, Ausführung `success=1`), `:57-66` (keine Stufen `low`/`medium`, erlaubt in
  `shared/schema.ts:619`), `server/services/activity-logger.ts:144-152` (`checkApiAbuse`, definiert `anomaly-detector.ts:257`, nie aufgerufen)
- **Code:**
  ```ts
  autoPunishmentEngine.evaluate({ id: inserted.id, userId: params.userId, anomalyType: params.type, severity: params.severity, evidence: params.evidence || {} })  // anomaly-detector.ts:331-337
  ```
- **Angriff:** – (Funktionslücke; Wirkung zeigt sich bei Brute-Force/API-Missbrauch)
- **Auswirkung:** Die Standardregeln „Kritischer Brute Force → IP-Ban“ und „API-Abuse → Shadowban“ greifen nie; `hardware_ban`-Regeln
  tun nichts. Das Admin-Dashboard zeigt trotzdem erfolgreiche Ausführungen, Anomalien gelten als erledigt. Schwellen `low`/`medium`
  werden still als `warning` behandelt.
- **Ursache:** Unvollständige Implementierung.
- **Fix:** IP und Geräte-ID in den Anomalie-Kontext aufnehmen (aus dem Activity-Log), `hardware_ban` implementieren oder aus
  `AUTO_PUNISHMENT_ACTIONS` entfernen, nicht ausgeführte Aktionen als `success=0` mit Grund buchen, `severityOrder` an das Schema
  angleichen, `checkApiAbuse` anschließen oder die Regel entfernen. Zusammen mit SEC-001 (Quelle statt Zielkonto bestrafen) umsetzen.

### [SEC-047] Docker-Härtung: Node 20 (EOL), Compiler im Laufzeit-Image, beschreibbarer App-Code, Compose ohne Härtung
- **Schweregrad:** Low
- **Status:** Verdacht (Konfiguration gelesen; Image nicht gebaut)
- **Quelle:** LOGIC-INFRA-14
- **Ort:** `Dockerfile:5`, `:26`, `:31`, `:51-55`, `docker-compose.yml:61-112`
- **Code:**
  ```dockerfile
  FROM node:20-alpine AS runner                  # Dockerfile:26
  RUN apk add --no-cache python3 make g++        # Dockerfile:31
  ... && chown -R appuser:appgroup /app/dist     # Dockerfile:55
  ```
- **Angriff:** – (Härtung; begrenzt die Folgen anderer Lücken)
- **Auswirkung:** (1) Node 20 ist seit 30.04.2026 End-of-Life (keine Sicherheitsupdates). (2) Compiler/Python bleiben im
  Laufzeit-Image. (3) `/app/dist` gehört `appuser`: der laufende Prozess kann seinen eigenen Code überschreiben (Persistenz nach
  einem Dateischreib-Fehler). (4) Compose: Port auf allen Interfaces (SEC-003), kein `read_only: true`, kein `cap_drop: [ALL]`, kein
  `security_opt: [no-new-privileges:true]`, keine Speicher-/PID-Limits (verstärkt SEC-007, SEC-008, SEC-019, SEC-020); `/app/logs`
  ohne Volume (Logs gehen beim Neuerstellen verloren). (5) `tailwindcss-animate` (Build-Werkzeug) steht in `dependencies` und zieht
  `tailwindcss`/`sucrase`/`glob`/`cross-spawn` ins Produktions-Image.
- **Ursache:** Image und Compose-Datei ohne Härtungsvorgaben.
- **Fix:** `node:22-alpine` (oder 24 LTS); `npm ci --omit=dev` in einer eigenen Stage mit Toolchain und nur `node_modules` kopieren;
  `dist` root-eigen und nur lesbar; in Compose `read_only: true` + `tmpfs: /tmp`, `cap_drop: [ALL]`, `no-new-privileges`,
  `mem_limit`/`pids_limit`, Volume für `/app/logs`, Port nur an 127.0.0.1; Build-Pakete nach `devDependencies`.

### [SEC-048] Hilfsskripte: Secret-Präfixe in `debug-env.ts`, fester Dev-`SESSION_SECRET`, feste Testpasswörter
- **Schweregrad:** Low
- **Status:** Verdacht (Skripte gelesen, nicht ausgeführt, weil sie Secret-Präfixe ausgeben)
- **Quelle:** LOGIC-INFRA-17
- **Ort:** `scripts/debug-env.ts:19`, `:31-34`; `scripts/start-dev.bat:4` (fester `SESSION_SECRET`, Art: Dev-Platzhalter; ebenso in der
  Historie in `.agent/workflows/test-ban-system.md`, Commit `d170e95`); `scripts/seed-testdata.ts:27`, `:67` (feste
  Klartext-Passwörter für Testkonten, keine `NODE_ENV`-Sperre)
- **Code:**
  ```ts
  console.log(`${k}: ${val ? (val.length > 5 ? val.substring(0, 5) + '...' : val) : 'undefined'}`); // debug-env.ts:34 – *SECRET*, DATABASE_*
  const safeContent = content.substring(0, 500).replace(/=[^ \n]{4,}/g, '=********');                 // debug-env.ts:19 – Werte mit Leerzeichen/≤3 Zeichen bleiben sichtbar
  ```
- **Angriff:** Jemand gibt die Ausgabe von `debug-env.ts` weiter (z. B. im Support), oder ein mit `start-dev.bat` gestarteter Server ist erreichbar.
- **Auswirkung:** `SESSION_SECRET` verliert 5 Zeichen Entropie; Werte ≤ 5 Zeichen erscheinen vollständig, Werte mit
  Leerzeichen/Anführungszeichen teilweise. Ein mit `start-dev.bat` gestarteter, erreichbarer Server hat ein öffentlich bekanntes
  Session-Secret (Session-Fälschung). Seed-Konten mit bekannten Passwörtern, falls gegen Produktion ausgeführt. Nicht im Docker-Image
  (der Runner kopiert `scripts/` nicht).
- **Ursache:** Diagnose- und Dev-Skripte ohne Rücksicht auf Secrets und Produktionsbetrieb.
- **Fix:** `debug-env.ts` nur noch „gesetzt/nicht gesetzt + Länge“ ausgeben; `start-dev.bat` zufälliges Secret erzeugen oder aus
  `.env` lesen; `seed-testdata.ts` mit Abbruch bei `NODE_ENV=production` und zufälligen Passwörtern.

### [SEC-049] Vite-Dev-Server im Entwicklungsmodus netzweit erreichbar (bekannte Advisories)
- **Schweregrad:** Low (nur bei `NODE_ENV=development`)
- **Status:** Verdacht (nicht nachgestellt; Entwicklungsmodus nicht gestartet)
- **Quelle:** LOGIC-INFRA-18
- **Ort:** `server/vite.ts:44-71` (`allowedHosts: true`, Zeile 66), `server/index.ts:255` (`HOST` Standard `0.0.0.0`), `package-lock.json`
  (`vite` im Bereich 4.0.0–6.4.5; `npm audit`: GHSA-p4f5-76q4-ffq7 „network-exposed dev server permits RCE“, GHSA-8g5g-mxqh-grgj
  `server.fs.deny`-Bypass)
- **Code:**
  ```ts
  allowedHosts: true as true,                              // server/vite.ts:66
  const host = process.env.HOST || "0.0.0.0";              // server/index.ts:255
  ```
- **Angriff:** Wer den Server im Entwicklungsmodus auf einem erreichbaren Host startet, öffnet die Vite-Middleware inkl. `/@fs/` für das Netz.
- **Auswirkung:** Dateizugriff bzw. laut Advisory Codeausführung auf dem Entwicklungsrechner durch Netzteilnehmer.
- **Ursache:** Veraltete Dev-Abhängigkeit, Dev-Server ohne Host-Einschränkung.
- **Fix:** `vite` aktualisieren; im Entwicklungsmodus `HOST` standardmäßig `127.0.0.1`, `allowedHosts` nicht `true`.

---

## Geprüft und sauber

Zusammengeführt aus allen sechs Berichten, nach Thema gruppiert. Sofern nicht anders angegeben, lokal nachgestellt.

**Passwörter und Login**
- Passwort-Hashing: bcrypt Cost 12 über SHA-256/Base64-Prehash (44 Byte, keine NUL, keine 72-Byte-Kürzung); Legacy-bcrypt (≤ 72 Byte) und scrypt (mit `timingSafeEqual`) werden beim Login umgehasht – `server/utils/password-hash.ts:6-45`, `server/auth.ts:270-280`. 900-kB-Passwort: 265 ms, 401.
- Timing-Enumeration beim Login: `burnPasswordCheck` gegen gleich teuren Dummy-Hash (`server/auth.ts:217`, `password-hash.ts:47-51`); 40 + 40 Versuche: existierend Median 256,5 ms, unbekannt Median 257,7 ms – kein messbarer Unterschied.
- Meldungen/Status beim Login: unbekannt und falsches Passwort identisch `401 Invalid username or password`; Sperre `429` auch für unbekannte Namen (`server/auth.ts:233,254,512-520`). Ausnahmen: gesperrte Konten (SEC-036), Registrierung (SEC-037).
- Login-Body (außer SEC-004): Objekte, Arrays, Zahlen, NUL, 100 000 Zeichen, 1-MB-Passwort, JSON-Array-Body → `401`, kein 500 (passport-local `lookup` gibt für Objekte `null`, `isLookupValue` in `user-storage.ts:15-16`, `verifyPassword` lehnt Nicht-Strings ab, `password-hash.ts:24`).
- Registrierung: `insertUserSchema` (ASCII-Name 3–30, E-Mail ≤ 254, Passwort 8–128 ohne gängige), reservierter Owner-Name auch in anderer Schreibweise → 400, `registration_enabled`, Wartungsmodus, Unique-Race über `users_username_lower_unique`/`users_email_lower_unique` + `uniqueViolationField` (`server/auth.ts:365-398`, `shared/validation.ts:14-22`).
- Owner-Bootstrap: nur bei gesetztem Name+Passwort (≥ 12 Zeichen), übernimmt ein fremdes Konto nur mit `INITIAL_OWNER_RESET_PASSWORD=true`, Legacy-Passwörter werden zufällig ersetzt (`server/db-migrations.ts:148-244`); Umbenennung auf den reservierten Namen → 400.
- Verifikations-Tokens (Speicherung): 256 Bit, nur SHA-256 gespeichert, 24 h, Retention löscht abgelaufene (`server/auth.ts:31-47`, `server/db-maintenance/token-hash.ts`) – nur nie einlösbar (SEC-026).
- Profil-/Passwort-Routen: anonym `GET /api/user`, `PATCH /api/profile`, `PATCH /api/profile/password` → 401; anonymer Logout 200 (harmlos); falsches aktuelles Passwort 5× → 429.

**Sitzungen und Cookies**
- Session-Fixation: `req.session.regenerate` bei Login, Registrierung und Passwortänderung (`server/auth.ts:165-175,485,531,682`); Session-ID wechselt, altes anonymes Cookie danach 401.
- Cookie-Flags: `connect.sid` `HttpOnly; SameSite=Lax`, 24 h, hinter vertrauenswürdigem Proxy mit `X-Forwarded-Proto: https` zusätzlich `Secure` (`server/routes/index.ts:111-119`); `ov_device` 128 Bit Zufall, `HttpOnly; SameSite=Lax; Secure` bei HTTPS, 180 Tage (`server/middleware/ban-check.ts:46-49`).
- Logout: `req.logout` + `session.destroy`, Sockets derselben Sitzung mit 4001 geschlossen (`server/auth.ts:558-585`); Cookie-Replay danach 401; Logout ohne CSRF-Token 403.
- Passwortänderung: aktuelles Passwort nötig, andere Sitzungen über `authStamp` beendet, eigene läuft mit neuer ID weiter, alle Sockets geschlossen (`server/auth.ts:654-691`, `deserializeUser` `:304`).
- HTTP-Sitzung bei Ban/Löschung/Rollenwechsel/Freeze: `deserializeUser` lädt den Benutzer bei jedem Request, prüft `authStamp` und Account-Ban (`server/auth.ts:294-313`); Rolle und Gruppenrechte kommen immer frisch aus der DB (`middleware/auth.ts:59-66`, `utils/permissions.ts:53-59`; degradierter Admin → 404); Freeze erlaubt nur GET/HEAD und `/api/logout`, pro Benutzer über alle Sitzungen (`ban-check.ts:100-121`); gefrorene Admins können sich nicht selbst auftauen. PostgreSQL-Sitzungen werden bei der Kontolöschung entfernt (`account-data.ts:81-84`, Spalte `sess` ist `text`, LIKE greift; 0 Zeilen nach Löschung). WebSocket-Upgrade prüft dieselben Bedingungen (`server/routes/index.ts:358-368`; Ausnahmen SEC-022).
- `GET /api/csrf-token`: legt Sitzung nur auf Abruf an (`saveUninitialized: false`), `apiLimiter` 1000/15 min/IP, Verfall nach 24 h (`server/routes/index.ts:104-132,198-202`).
- Client: CSRF-Token nur im Modulspeicher, bei `403 Invalid CSRF Token` neu geholt; `queryClient.clear()` bei Login/Logout/Registrierung; keine Tokens/Passwörter in `localStorage` (`client/src/lib/queryClient.ts:11-85`, `client/src/hooks/use-auth.tsx:40-97`).

**CSRF, CORS, Header**
- CSRF: `validateCsrf` für alle `/api`-Methoden außer GET/HEAD/OPTIONS vor allen Routern und vor multer (`server/routes/index.ts:227`, `server/auth.ts:52-69`); ohne/leeres/fremdes Token → 403 für JSON, Multipart (`/api/posts`, `/api/profile-upload`), `text/plain`, Login/Registrierung/Logout, DELETE; Token wird bei Login/Registrierung/Passwortwechsel erneuert. Kein `urlencoded`-Parser, kein Method-Override.
- Der `!==`-Vergleich des CSRF-Tokens (`server/auth.ts:58`) ist nicht praktisch angreifbar: 256-Bit-Token pro Sitzung, eine fremde Seite kann den Header ohne erfolgreichen CORS-Preflight nicht setzen und das Token nicht lesen (`/api/csrf-token` ohne `Access-Control-Allow-Origin` für fremde Origins); `timingSafeEqual` wäre nur Härtung.
- CORS: fremde Origin, `null`, Präfix-Host (`127.0.0.1:5176.evil.example`) → kein `Access-Control-Allow-Origin`; nur eigene Origin mit Credentials (`server/utils/origins.ts:16-28`, Preflight nachgestellt).
- WebSocket-Origin: fremde Origin und `null` → 403; ohne Origin akzeptiert (bewusst, ATK-RT-4); der Server liest keine Client-Frames (`server/routes/index.ts:379-402`).
- CSP/Header: `script-src 'self'` (Produktion), `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`, `connect-src` nur eigener Host, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Content-Type-Options`, COOP/CORP; Uploads mit `sandbox`-CSP und `nosniff` (`server/index.ts:56,97-98`; Header von `/`, `/api/*`, `/uploads/*`, `/assets/*` geprüft). `Permissions-Policy` fehlt nur auf `/api/health` und `/uploads/*` – ohne Wirkung für JSON/Bilder. HSTS siehe SEC-042.
- Middleware-Reihenfolge: Session/Passport → Staff-Assets → Ban-Check → Monitoring → Wartung → CSRF → Auth-Routen (`server/routes/index.ts:132-230`); IP-/Geräte-Bans gelten damit auch für Login/Registrierung.

**Staff-Autorisierung**
- Routen-Guards, alle 50 Staff-Routen einzeln (`matrix.ts`, 16 Rollen je Route): anonym und Benutzer überall `404 {"error":"Not found"}` (`server/routes/index.ts:235`, `middleware/auth.ts:20-26`); Admin ohne/mit leerer Gruppe überall 403; jeder Ein-Recht-Admin erreicht genau die Routen seines Rechts (`dashboard` → `/stats`; `users` → `/users*`, `/bulk/users`; `reports` → `/admin/reports*`, `/bulk/reports`, `/bulk/posts`, `GET/PATCH /api/reports`; `logs` → `/logs*`, `/monitoring/*`; `settings` → `/settings*`; `security` → `/bans*`; `auto_punishment` → `/auto-punishments*`; `groups` → `/groups*`; `analytics`, `performance`, `stress_test`, `tickets` → `/api/tickets/stats`); Owner-only `/reset-roles`, `DELETE /api/tickets/:id`, `POST /api/tickets/:id/restore`. Keine Route nur mit `isAdmin` im Admin-Router (`admin.ts:28` + Guard je Route). Die Lücken liegen nicht in den Guards, sondern im Ziel der Aktion (SEC-002, SEC-005, SEC-006, SEC-013, SEC-014, SEC-021).
- Rollenwechsel nur durch Owner: `role`/`isAdmin` von Nicht-Owner → 403, auch am eigenen Konto (`admin.ts:228-232`); letzter Owner geschützt (`admin.ts:240-245`). Altfeld `isAdmin` wird bei jedem Rollenwechsel synchronisiert (`admin.ts:233-237`), nur Owner setzen es, Registrierung/Profil übernehmen es nicht → kein Wartungsmodus-Bypass über die API.
- Gruppen: eigene Gruppe ändern → 403 `SELF_GROUP_CHANGE` (`admin-groups.ts:185`, auch über `PATCH /users/:id`, `admin.ts:250-255`); Gruppe mit fremden Rechten anlegen/erweitern/bearbeiten/löschen → 403 `PERMISSION_ESCALATION` (`admin-groups.ts:65,111-114,145`); unbekannte Rechte → 400; Owner-Konten → 403; Gruppe löschen entzieht Rechte sofort (`:151`). Gruppe an `role=user` vergeben ist wirkungslos (`permissionsOf` verlangt `role === "admin"`, `utils/permissions.ts:56`) – Härtung: `checkGroupAssignment` nur für Admins zulassen.
- Owner als direktes Ziel: PATCH/DELETE/Ban/Bulk-Ban gegen Owner → 403 bzw. „owners cannot be banned“; `canDeleteContent` und `bulkDeletePosts` schützen Owner-Inhalte (Ausnahmen SEC-013, SEC-021, SEC-001).
- Bulk-Aktionen: max. 100 IDs, Duplikate entfernt (`admin.ts:567`), 101 IDs → 400; Selbstsperre abgelehnt; ohne CSRF 403; Admin-Limiter 200/15 min (`admin.ts:467-473`); jede Aktion in `bulk_action_logs`.
- Interne Ticket-Notizen nur für Owner (sehen/ändern/anlegen; `support-storage.ts:216-236`, `ticket-service.ts:315`, `tickets.ts:227-229`); Admin mit `tickets` darf den Status nur auf `closed` setzen (`tickets.ts:171-176`); Ersteller sieht keine Staff-IDs/-Namen.
- Stress-Tests: eigene Berechtigung, Dauer ≤ 300 s, Intensität als Enum, nur ein Lauf zugleich (`security.ts:13-27`) – Wirkung siehe SEC-020.
- Frontend vs. Server: jede im UI versteckte Aktion wird serverseitig geprüft; keine Prüfung nur im Frontend (Staff-UI, Lösch-Buttons `post-card.tsx:79`, `post-view.tsx:380,463`, Mod-Panel `mod-panel.tsx:423-428`, Community-Anlage, Ticket-Status, „Default Blue“). Das Staff-UI ist teils strenger als der Server (`client/src/staff/index.tsx:33-37`) – Funktionsfehler, keine Lücke.

**Autorisierung der Nutzer-Routen**
- Mass Assignment: `adminUpdateUserSchema` (`shared/schema.ts:635-667`), `updateProfileSchema`, `insertUserSchema`, `createPostSchema`, `insertCommentSchema`, `insertReportSchema`, `messageSchema`, `insertThemeSchema`, `preferencesSchema`, `createTicketSchema`, `insertCommunitySchema.omit(...)` verwerfen unbekannte Felder; getestet mit `role/isAdmin/adminGroupId/verified/karma/isShadowBanned/isFrozen/emailVerified/id/createdAt/password` (Profil/Admin), `authorId/karma/mediaUrl/mediaType` (Post), `reporterId/status`, `senderId/read`, `userId/id`, `createdBy/assignedTo/status`, `creatorId` – stets Aufrufer bzw. Standardwerte.
- ID-Parameter: `validateIdParams` (`^[1-9]\d{0,9}$`, ≤ 2^31-1, `params.ts:17-24`) an allen Routern mit IDs (auch Staff: `admin.ts:30`, `admin-groups.ts:21`, `mod-performance.ts:9`, `tickets.ts:15`, `reports.ts:15`); Body-IDs über `parseId`/zod.
- Gebannte/eingefrorene Konten: Account-Ban → 401 auf allen geschützten Routen; Freeze → 403 `ACCOUNT_FROZEN` auf allen Nicht-GET-Routen (an Post, Kommentar, Folgen, Beitritt, KI getestet).
- Posts/Kommentare/Reaktionen/Merken: privat bzw. Shadow → 404 für Unbefugte (`canViewPost`, `community-access.ts:88-91`); `GET /api/posts?communityId=<privat>` → `[]`; `POST /api/posts` privat/Nicht-Mitglied 404/403, Community-Ban 403; Löschen fremd 403, Community-Mods ohne Löschrecht (`permissions.ts:9-14`); Save/React/Like/Kommentar privat 404, Community-Ban 403 (`canInteractWithPost`); `DELETE …/save` nur eigene Zeile.
- Meldungen (Nutzerseite): privater Inhalt 404, eigener Inhalt 400, Duplikat 409; `GET/PATCH /api/reports` für Nicht-Staff 404; Community-Reports fremder Communities 403/404, Reporter-ID/IP für Nicht-Staff entfernt (`communities.ts:547-553`).
- Benutzer/Profile/Folgen: `/saved` fremd 403; privates Profil (Profil-Unterrouten) anonym 403 (Rest siehe SEC-011); `toPublicUser`, E-Mail nur für sich selbst; Follow-Routen nur eigene Beziehung, sich selbst 400; Listen nur eigene Daten; `GET /api/search` anonym 401.
- Communities: alle 33 Moderationsaufrufe als Fremd-Owner/-Moderator/Benutzer → 403; Moderator gegen Owner/Moderatoren 403 (`:332-334,369,482,625-631`); Community-Ban verhindert Wiederbeitritt, Einladen/Ernennen/Annehmen gebannter Nutzer 409; Mitgliederliste privat nur Mitglieder/Staff; Annehmen nur bei offener Anfrage; letzter Owner geschützt; Owner kann nicht austreten.
- Nachrichten: nur Konversation des Aufrufers (`message-storage.ts:101-111`), auch mit `?before=`; Senden nur bei gegenseitigem Folgen, Absender = Session; zurückgehaltene Nachrichten Shadow-gebannter Absender erscheinen beim Empfänger nicht und zählen nicht; DMs werden nicht ins Activity-Log geschrieben.
- Benachrichtigungen: fremde ID bei read/delete → 404 (`notification-storage.ts:174-201`); Listen/Zähler nur eigene; Präferenzen nur Flags.
- Themes: fremde Themes → 404; fremde Hintergrund-Datei löschen → 403 `NOT_FILE_OWNER` (`themes.ts:162-172`, inkl. `dirname`-Prüfung).
- Tickets (Nutzerseite): fremde Tickets in allen Routen 404, `?createdBy=` für Nicht-Staff überschrieben (`ticket-service.ts:95-98`); fremde Kommentare über eigenes Ticket 404; Ersteller darf nur schließen; `relatedUserId`/`relatedPostId` nur als ID zurückgegeben.
- KI (`ai.ts`): anonym 401, eingefroren 403, gebannt 401.

**Eingaben und Ausgabe-Kodierung**
- SQL-Injection: PostgreSQL-Pfad nur gebundene Werte/Spaltenobjekte, `sql.raw` nur in Migrationen mit Konstanten; SQLite-Pfad mit dynamischen Spalten nur aus zod-gefilterten/festen Schlüsseln, `IN (...)` aus Platzhaltern; `ORDER BY`/`sortBy` per Whitelist (`tickets.ts:99`, `mod-performance.ts:14-16`); LIKE in Benutzersuche/Admin-Liste escaped (`user-storage.ts:19,556-574`, `admin.ts:96-97`). Ticket-Suche und SQLite-`like()` in `admin.ts:445-450`/`monitoring.ts:40-45` escapen Platzhalter nicht – nur Funktionsfehler, keine Injektion.
- XSS: einzige `dangerouslySetInnerHTML`-Stelle (`client/src/components/ui/chart.tsx:73`) nur mit Konstanten; kein Markdown/Linkify; i18n `escapeValue:false` in React unkritisch; externe Links nur über `safeExternalUrl` (`client/src/lib/safe-url.ts:9-29`) bzw. `websiteField`/`httpUrl` serverseitig; Theme-Werte über `isSafeGradient`/`isSafeColorValue`/`safeBackgroundImageUrl`/`safeFontName`; kein `res.send` mit dynamischem HTML; Verifikations-Mail escaped den Benutzernamen.
- SSRF / Open Redirect: keine serverseitigen Requests mit Benutzer-URL (nur Groq mit festem Host, `imageContext` wird nicht gesendet, und SendGrid); kein `res.redirect`; Client-Navigation nur mit serverseitigen `actionUrl`s bzw. festen Präfixen.
- Path Traversal: `/uploads/../../etc/passwd`, `..%2f`, `%2e%2e` → 403, `....//` → 404; alle `fs`-Pfade aus serverseitig erzeugten Namen. Das `fs.existsSync` auf `req.path` (`server/index.ts:92-94`) speist nur ein Debug-Log (Härtung: entfernen).
- Prototype Pollution: keine Merges von Request-Objekten; `qs` verwirft `__proto__`, zod entfernt es, multer-Body ist `Object.create(null)`; Multipart-`__proto__[isAdmin]` ohne Wirkung.
- ReDoS: alle Server-Regexe linear; mit 1-MB-Eingaben ≤ 64 ms (`redos.ts`).
- Validierung: Pfad-Parameter, `:username`/`:slug` (Länge, Steuerzeichen), Bodies per zod mit Längen/Enums/NUL-Prüfung, Query über `queryString`/`queryInt`/`parsePagination`/`nonStringQuery`. Einzige ungeprüfte Body-Eingabe: SEC-005.
- Body-Limit JSON: 1,1 MB → 413 `PAYLOAD_TOO_LARGE` (`server/index.ts:75`).
- Bilder-Uploads: Signatur zum MIME-Typ, Neukodierung im eigenen Format mit Pixelgrenze pro Frame (`file-upload.ts:8-118`); Profilbilder auf WebP 512/1800 px, 50 MP; SVG als `image/png` → 400 `INVALID_SIGNATURE`, als `image/svg+xml` → 400; Dateinamen/Endungen serverseitig aus dem MIME-Typ; Post-Uploads mit `fields: 20, fieldSize: 256 KB, files: 1` (`file-upload.ts:171`). Ausnahmen: SEC-007, SEC-008, SEC-017, SEC-030.

**Datenabfluss und Datenschutz**
- Öffentliches Benutzerobjekt `toPublicUser` als Allowlist ohne E-Mail, Hash, Ban-/Freeze-Status, Admin-Gruppe (`server/utils/public-user.ts:6-18`); `toSelfUser` ohne `isShadowBanned`/Hash (`:21-31`); `deserializeUser` entfernt das Passwort (`server/auth.ts:315`); `/api/admin/users` ohne Passwort-Spalte.
- Benachrichtigungs-Akteur nur `id, username, displayName, avatarUrl, profilePictureUrl`, WS-Push nur `id, username, profilePictureUrl`; System-Benachrichtigungen ohne Staff-Namen (`notification-storage.ts:149-170`, `notification-service.ts:133-150`, `notifications.ts:22-37`).
- Community-Mitglieder/Bans/Anfragen nur minimale Felder (`community-storage.ts:298-325,482-505,563-580`).
- Private Community-Beiträge per REST: Feed, Detail, Kommentare, Profil-Listen, Liked/Saved filtern über `canViewCommunity`/`hiddenCommunityIds`; Nicht-Mitglied und gekicktes Mitglied → 404 (Ausnahmen SEC-009, SEC-010).
- WebSocket-Frames `new_post`/`new_comment` nur IDs, private Communities nur an Mitglieder/Staff, Shadow-Autoren nur an Autor/Staff/Shadow (`community-access.ts:131-153`); `new_report` nur ID an Staff mit `reports` (`reports.ts:71-78`); Nicht-Mitglied erhielt keinen Frame des privaten Beitrags.
- Shadow-Ban (PostgreSQL): Aktionen erzeugen keine Benachrichtigungen, Zähler/Listen lassen Shadow-Konten aus (`notification-service.ts:48-54`, `user-storage.ts:426-508`); Ausnahmen SEC-018, SEC-027.
- Fehlermeldungen: `sendInternalError`/`globalErrorHandler` liefern nie Meldung oder Stack (`server/utils/http-errors.ts:42-46`, `server/middleware/error-handler.ts:53-58`); kaputtes JSON, 1,1 MB, `%00`, `%ff%fe` → generische JSON-Fehler (Ausnahme ohne `NODE_ENV`: SEC-041).
- Logs: `redact()` entfernt Query-Parameter, Secrets, Bodies und maskiert E-Mails (`server/logger/redact.ts:9-89`, `server/logger/index.ts:322`); Konsole gepatcht; unbekannte Login-Namen nur als `[unknown account]`/Hash-Tag (`server/auth.ts:122-124`); Testpasswort in `activity_logs` und Serverlog: 0 Treffer; in `logs/*.log` keine E-Mails, Hashes, Tokens, DM- oder Beitragstexte. Dateirechte 0640/0750, root-eigen, `logs/` in `.gitignore`/`.dockerignore`.
- Admin-Logansichten: `toAdminLogRow` maskiert IP, entfernt UA/E-Mail/Session/Fingerprint, schwärzt E-Mails/IPs in Texten (`server/utils/redact.ts:85-117`); Anomalien maskiert (`monitoring.ts:99-109`); Report-Listen ohne bzw. mit maskierter Melder-IP, Melder-IP wird nicht mehr gespeichert (`content-storage.ts:645-649`); volle IPs/Geräte-IDs nur im Ban-Register (`security`, beabsichtigt). Ausnahme CSV: SEC-024.
- Secrets at rest: Verifikations-Tokens nur SHA-256, `smtp_password` AES-256-GCM (`server/db-maintenance/secret-box.ts`), sensible Settings in der API maskiert und Speichern der Maske überschreibt nicht (`admin.ts:518-521`, `settings.ts:71`); Session enthält nur einen gekürzten SHA-256 des Hashes.
- Kontolöschung (PostgreSQL): Sessions, Logs, Anomalien, Bans, Tokens, Themes, Saved werden bereinigt (`account-data.ts:53-84`) – Ausnahmen SEC-009, SEC-028, SEC-029.

**Nebenläufigkeit**
- Post-Reaktionen (20× parallel → 0/1 Zeile, Karma konsistent; Advisory-Lock + `post_likes_user_post_unique`), Kommentar-Likes (21× → 1 Zeile), Merken (20× → 1 Zeile), Reports (20× → 1×201, 19×409, `createReportOnce`), öffentlicher Community-Beitritt (20× → 1 Mitgliedschaft), Ticket-Nummern (10× → 10 verschiedene, Unique + Retry), Post-Cooldown (10× → 1×201, 9×429, `createPostWithCooldown`), Registrierung gleicher Name (Unique-Indizes). Ausnahmen: SEC-035, SEC-001.
- Auto-Punishment: freeze/ban wird bei Konten < 24 h auf Warnung herabgestuft (`auto-punishment-engine.ts:114-121`); Massen-Reports gegen ein Opfer lösen keine automatische Aktion aus (`checkMassAction` zählt nur den Melder, `anomaly-detector.ts:64-101`).

**Infrastruktur, Abhängigkeiten, Secrets**
- Secrets im aktuellen Code: keine Schlüssel/Passwörter im Servercode; `.env` nie eingecheckt; `.env.example` in allen Versionen nur Platzhalter.
- Secrets in der Git-Historie (141 Commits, `git log -p --all`): keine echten Secrets (SendGrid/Groq/GitHub/AWS-Schlüssel, private Schlüssel, DB-URLs mit Passwort). Treffer nur Code, Platzhalter, feste Dev-Werte (SEC-048) und ein Testkonto-Passwort im Kommentar einer Testdatei; nie eingecheckt: `.env`, `*.db`, `*.pem`, `*.key`, Logs.
- `npm audit` (Produktion: 1 kritisch, 5 hoch, 6 mittel), Erreichbarkeit: nur `ws` erreichbar (SEC-019). Nicht mit Angreifereingaben erreichbar: `cross-spawn`, `tar`, `glob`/`minimatch`/`semver`/`sucrase` (Build/Installation), `follow-redirects` (nur Stress-Tests gegen localhost), `qs` (nur `parse` ohne `comma`), `i18next` (nur Client, eigene Ressourcen), `zod 3` (durch 1-MB-Body und `.max()` begrenzt). Dev: `vite` → SEC-049; `esbuild` nur als Bundler.
- SQLite-Datei außerhalb `uploads` erzwungen, Verzeichnis 0700, Datei + `-wal/-shm/-journal` 0600 (`server/db.ts:842-863`).
- Docker-Image-Inhalt (statisch): Runner als `appuser`, kopiert nur `dist`, `shared`, `migrations`, `drizzle.config.ts`; `.dockerignore` schließt `.env*`, `*.db`, `uploads/`, `logs/`, `*.pem`, `*.key`, `.git`, `tests/`, `scripts/` aus; Healthcheck nur `/api/health` → `{"status":"ok"}`; Postgres-Port nicht veröffentlicht (Härtung siehe SEC-047).
- Hinter Nginx (Beispiel `DEPLOYMENT.md:280-288`): `$proxy_add_x_forwarded_for` + Vertrauen nur für private Adressen → `req.ip` = echte öffentliche Client-IP, vorangestellte private Adressen werden übersprungen (per Docker-Echo-Test bestätigt); Problem nur beim Direktzugriff (SEC-003).
- Debug-Endpunkte: keine Debug-/Diagnose-Route im Server; `scripts/*.ts` nicht über HTTP erreichbar und nicht im Image.

---

## Nicht geprüft

- **SQLite-Modus** (`USE_SQLITE=true`): nur für SEC-018 und SEC-040 kurz mit eigenem Testserver betrieben; alle übrigen Autorisierungs-, Race-, Upload- und Auth-Tests liefen nur gegen PostgreSQL, die SQLite-Zweige (Storage, `retention.ts`, `support-storage.ts`) wurden nur gelesen.
- **Docker-Netz, `TRUST_PROXY=true` und IPv6** (ATTACK_SURFACE Nr. 25): Docker-Image nicht gebaut (`npm ci` hätte die Paketregistrierung über den Sandbox-Proxy gebraucht), Container-Laufzeit (Dateirechte von `/app/uploads`, `/app/logs`, tatsächliche Pakete) nicht geprüft; externe IPv6-Clients über den docker-proxy nicht nachstellbar (Testhost ohne IPv6) – SEC-003, SEC-047.
- **Mehr-Instanz-Betrieb** (prozesslokale Limiter/Zähler, SEC-025): nur eine Instanz verfügbar.
- **Speicher- und Verfügbarkeitsangriffe bis zum Absturz:** SEC-007/SEC-008 nur bis 3,7 GB RSS gemessen (V8-Heap-Limit 8 GB auf gemeinsam genutzter Maschine), animierte WebP-Bomben nicht separat gemessen (gleicher Codepfad), SEC-019 und SEC-020 absichtlich nicht ausgeführt; Stress-Tests generell nicht gestartet (gemeinsamer Testhost).
- **Externe Dienste** (SendGrid-Mail, Groq-KI): ohne API-Schlüssel nicht auslösbar; nur Code gelesen.
- **Produktive Logwege und Caches** (Docker `json-file`, Reverse-Proxy-Logs/-Caches, CDN-Verhalten bei `Cache-Control: public`) und die tatsächliche **Reverse-Proxy-Konfiguration** (liegt nicht im Repository; nur das Beispiel in `DEPLOYMENT.md:273-290` berücksichtigt).
- **Neon-/Split-Rollen-Betrieb** (`DB_APP_PASSWORD`): nicht konfiguriert.
- **Browser-Verhalten:** SameSite in echten Browsern, Cookie-Löschen zur Umgehung von Geräte-Bans, Client-Speicher (`localStorage`/`sessionStorage`); XSS im echten Browser nicht erneut ausgeführt (`tests/attacks/xss.browser.attack.mjs` existiert; Bewertung beruht auf der vollständigen Senken-Suche).
- **Vite-Entwicklungsmodus** (`server/vite.ts:44-97`, `NODE_ENV=development`): nicht gestartet; nur der Produktionspfad `serveStatic` geprüft (SEC-049).
- **WebSocket-Zustellung im Detail:** Staff-Ereignis `new_report` nur aus dem Code; `broadcastAboutPost`/Notification-Push nur teilweise live mitgeschnitten (DATA, AUTH, LOGIC-INFRA), nicht für jede Route.
- **Vollständige Matrix „jede Nutzer-Route × gebannt/eingefroren“:** an repräsentativen Routen getestet, weil beide Sperren global vor allen Routern wirken (`deserializeUser`, `banCheckMiddleware`).
- **Vorhersagbarkeit von `Math.random()`** für Upload-Namen (SEC-009): nicht praktisch nachgestellt.
- **`GET /api/feed/communities`** (`server/routes/index.ts:253`): nur gelesen (nutzt `filterVisiblePosts` und Mitgliedschaften des Aufrufers).
- **Retention-Lauf mit echten Altdaten:** Logik gelesen; Wirkung durch `tests/e2e/exposure.db.test.ts` abgedeckt, nicht erneut ausgeführt (der Lauf in SEC-005 war ein gezielter Einzeltest).
- **Phase-0-Kandidat 3** (Verifiziert-Status des handelnden Mitarbeiters in Ticket-Systemeinträgen, `server/services/ticket-service.ts:30`): nicht nachgestellt.
- **Owner gegen Owner** (ein Owner stuft einen anderen herab): als gewollte Gleichrangigkeit der Owner nicht bewertet.
- **Kein Sicherheitsproblem, daher kein Finding:** fehlender Profanity-Filter für Kommentare/Nachrichten (ATTACK_SURFACE Nr. 19); Phase-0-Kandidaten 4 und 5 (UI: „Melden“ auf eigenen Beiträgen, Ticket-Formular auf 390 px Breite).

---

## Frühere Audit-Runden

Die Runden 1–3 (Oktober 2026: Routen-, Formular- und Angriffsszenario-Tests, 1261 Tests) sind in
[`docs/SECURITY_AUDIT.md`](docs/SECURITY_AUDIT.md) dokumentiert, die Rohbefunde in `docs/audit/findings-*.json` und
`docs/audit/attacks/`. Die dort und in Code-Kommentaren verwendeten Kennungen (`SEC-0xx`, `ATK-…`) gehören zu diesen
früheren Runden und sind **nicht** identisch mit den SEC-Nummern dieses Berichts. Bereits behobene Punkte sind hier nicht
aufgeführt; neu bewertet wurden ATK-AUTH-2 (→ SEC-025) und ATK-AUTH-16 (→ SEC-037). Das Inventar der Angriffsfläche
(Endpunkte, Uploads, WebSocket, Jobs, Umgebungsvariablen, Datenspeicher, 30 Auffälligkeiten) steht in
[`docs/audit/ATTACK_SURFACE.md`](docs/audit/ATTACK_SURFACE.md).

## Behebung (Phase 2)

Wird in Phase 2 ergänzt: Tabelle ID, Schweregrad, Status, Commit, Test.
