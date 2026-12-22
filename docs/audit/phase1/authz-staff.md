# Phase 1 – AUTHZ-STAFF: Autorisierung der Staff-Routen

Bereich: Berechtigungen aller Staff-Routen (Admin, Owner, Admin-Gruppen, Gruppenrechte).
Geprüfte Dateien (vollständig gelesen): `server/routes/admin.ts`, `admin-groups.ts`, `security.ts`, `analytics.ts`,
`mod-performance.ts`, `monitoring.ts`, `tickets.ts`, `reports.ts`, `server/routes/index.ts`, `server/utils/permissions.ts`,
`server/middleware/auth.ts`, `server/middleware/ban-check.ts`, `server/services/ticket-service.ts`,
`bulk-action-service.ts`, `auto-punishment-engine.ts`, `auto-punishment-defaults.ts`, `anomaly-detector.ts`,
`settings.ts`, `server/utils/redact.ts`, `server/utils/admin-input.ts`, `server/staff-assets.ts`,
`server/db-maintenance/retention.ts`, Staff-Teile von `shared/schema.ts`, `server/auth.ts` (deserializeUser, Profil, Login),
Client: `client/src/staff/**` (Navigation, Routen, Dashboard), `client/src/lib/protected-route.tsx`, `client/src/hooks/use-auth.tsx`.

Testumgebung: eigener Server Port 5172, DB `ovp1_staff` (Kopie von `ovbase`), `TRUST_PROXY=true`.
Prüfskripte: `/tmp/claude-0/s/125366839560/scratchpad/phase1/authz-staff/` (`matrix.ts`, `s1-users-vs-admins.ts`,
`s3-self-escalation.ts`, `s4-tickets-reports.ts`, `s9b-comment.ts`, `s6-autopunish-owner.ts`, `s6b-anon-freeze.ts`,
`s7-settings-allowlist.ts`, `s10-retention.ts`, `s11-bulk.ts`; Start mit `./run.sh <skript>`).

Rollen-Matrix (`matrix.ts`): jede der 50 Staff-Routen wurde als anonym, normaler Benutzer, Admin ohne Gruppe, Admin mit
leerer Gruppe, Admin mit genau einer der 12 Berechtigungen und Owner aufgerufen (ungültige Bodies / unbekannte IDs, damit
nichts verändert wird). Ergebnis: **keine Abweichung** vom Soll (Details unter „Geprüft und sauber“). Die Lücken liegen
nicht in den Routen-Guards, sondern darin, **auf wen** und **mit welcher Wirkung** eine erlaubte Aktion zielt.

---

## Findings

### [AUTHZ-STAFF-1] Admin mit nur „users“ (oder nur „security“) sperrt, friert ein, ändert und löscht Admins mit mehr Rechten und hebt Owner-Sperren auf
- **Schweregrad:** High
- **Status:** Bestätigt
- **Ort:** `server/routes/admin.ts:221-225` (PATCH), `:311-317` (DELETE), `:686-695` (`createBan`, genutzt von `POST /api/admin/bans` und `POST /api/admin/users/:id/ban`), `:778-792` (unban), `:588-601` (bulk); `server/services/bulk-action-service.ts:66-71`, `:116-127`
- **Code:**
  ```ts
  // admin.ts:223 – einziger Schutz beim Ändern: Owner
  if (target.role === "owner" && !callerIsOwner) { return forbidden(res, "Only owners can change owner accounts", "OWNER_PROTECTED"); }
  // admin.ts:312 – DELETE: nur Owner und man selbst geschützt
  if (targetUser.role === "owner") { return res.status(403)... }
  // admin.ts:693-694 – createBan
  if (target.id === caller.id) return forbidden(res, "You cannot ban yourself", "SELF_BAN");
  if (target.role === "owner") return forbidden(res, "Owners cannot be banned", "OWNER_PROTECTED");
  // bulk-action-service.ts:71 / :116-127 – Bulk-Ban schützt nur Owner, Bulk-Unban prüft gar nichts
  if (user.role === "owner") { fail(userId, "owners cannot be banned"); continue; }
  ```
- **Angriff:** Angreifer = Admin, dessen Gruppe nur `users` enthält. Opfer = Admins mit allen 12 Rechten (`s1-users-vs-admins.ts`):
  1. `PATCH /api/admin/users/<opfer>` `{isFrozen:1}` → 200; das Opfer bekommt bei jeder schreibenden Anfrage 403 `ACCOUNT_FROZEN` (ohne `frozenUntil` dauerhaft) und kann sich nicht selbst entsperren.
  2. `POST /api/admin/users/<opfer>/ban` → 200; Sitzung des Opfers sofort ungültig (401), Neuanmeldung „Your account has been banned“.
  3. `POST /api/admin/bulk/users` `{user_ids:[<opfer>],action:"ban"}` → `{"success":1}`, Opfer 401.
  4. `PATCH …` `{isShadowBanned:1, username:"renamed_…", email:"attacker_…@evil.test", karma:-1000, verified:0}` → 200, alles übernommen.
  5. `DELETE /api/admin/users/<opfer>` → 200, Konto samt Daten gelöscht.
  6. Owner sperrt einen Admin (`POST /users/<rogue>/ban`), der `users`-Admin hebt die Sperre wieder auf (`POST /users/<rogue>/unban` → `revoked:1`), der gesperrte Admin meldet sich erfolgreich an (200).
  Dasselbe mit nur `security`: `POST /api/admin/bans {ban_type:"account", user_id:<admin mit mehr Rechten>}` → 200, Opfer 401 (`s7-settings-allowlist.ts`).
  Gegenprobe Owner als Ziel: 403 `OWNER_PROTECTED` bzw. Bulk „owners cannot be banned“ – nur Owner sind geschützt.
- **Auswirkung:** Ein Admin mit einem einzigen Recht entfernt jeden anderen Admin (auch solche mit allen Rechten) dauerhaft
  aus dem System, sperrt ihn aus, benennt ihn um, ändert seine E-Mail, oder macht Owner-Entscheidungen (Sperre eines
  Admins) rückgängig. Die Rechte-Hierarchie, die für Gruppen gilt (`holdsAll`), gilt für Konten nicht.
- **Ursache:** Es gibt keine zentrale Regel „wer darf auf welches Konto wirken“. Jede Route prüft nur `role === "owner"`
  (und teils sich selbst); das Gruppen-Prinzip „nie mehr als man selbst hat“ (`server/utils/permissions.ts:68-73`,
  `admin-groups.ts:176-195`) wird bei Konto-Aktionen nicht angewandt.
- **Fix:** Eine Funktion in `server/utils/permissions.ts`, z. B. `canActOnAccount(caller, target)`: Owner dürfen alles
  (außer eigene Sperre); Nicht-Owner nie auf Owner, nie auf sich selbst (für Sanktionen/Aufheben), und auf Admins nur, wenn
  `holdsAll(caller, permissionsOf(target))` gilt (oder: Admin-Konten nur durch Owner). Aufrufen in **allen** Vorkommen:
  `PATCH /api/admin/users/:id` (admin.ts:201), `DELETE /api/admin/users/:id` (:304), `createBan` (:686, deckt
  `POST /bans` und `POST /users/:id/ban`), `POST /users/:id/unban` (:778), `PATCH /bans/:id/revoke` (:736, für Bans mit
  `userId`), `bulkBanUsers`/`bulkUnbanUsers` (bulk-action-service.ts:56, :116). Zusätzlich: Sperren, die ein Owner
  gesetzt hat (`createdBy` = Owner), nur durch Owner aufheben.

### [AUTHZ-STAFF-2] Auto-Punishment ohne Staff-/Owner-Schutz: Admin mit nur „auto_punishment“ sperrt Owner, Anonyme frieren Owner ein
- **Schweregrad:** High
- **Status:** Bestätigt
- **Ort:** `server/services/auto-punishment-engine.ts:24-48`, `:113-121`, `:160-200`; `server/routes/admin.ts:828-842`; `server/services/anomaly-detector.ts:17-58`, `:284-340`; `server/services/auto-punishment-defaults.ts:10-23`
- **Code:**
  ```ts
  // auto-punishment-engine.ts:24-31 – einzige Ausnahme ist eine Env-Whitelist, keine Rollenprüfung
  async evaluate(anomaly) { if (!anomaly.userId) return; if (this.WHITELIST.includes(anomaly.userId)) { ... return; } ...
  // :166-181 – shadow_ban ohne Reifeprüfung; :184-199 temp_ban/permanent_ban für jedes Konto
  case 'shadow_ban': const [shadowBan] = await db.insert(bans).values({ banType: 'shadow', userId: anomaly.userId, ...
  // anomaly-detector.ts:296-308 – Dedup per SELECT-then-INSERT ohne Sperre (Race)
  const [existing] = await tx.select().from(anomalyEvents).where(... 'open', 5 min ...).limit(1);
  if (existing) { ...; return; }
  ```
- **Angriff:**
  1. Admin, dessen Gruppe nur `auto_punishment` hat: `POST /api/admin/auto-punishments/rules`
     `{anomalyType:"brute_force_login", severityThreshold:"high", action:"permanent_ban", escalateAfterCount:1, cooldownHours:0, actionReason:"…"}` → 200.
     Dann (anonym, je Versuch eigene Adresse) 10 falsche Logins für den Benutzernamen eines Owners (Konto > 24 h alt;
     im Test per `created_at` in der eigenen DB gealtert). Nach ~8 s: 4 Account-Bans `created_by_type=auto_punishment`
     auf dem Owner, laufende Owner-Sitzung 401, Neuanmeldung 401 „Your account has been banned“ (`s6-autopunish-owner.ts ban`).
     Mit `action:"shadow_ban"` klappt es auch bei frisch angelegten Owner-Konten (keine Reifeprüfung): Owner `is_shadow_banned=1`
     (`s6-autopunish-owner.ts shadow`).
  2. Ohne jeden Admin, nur mit den Standardregeln: 10 falsche Logins (anonym) für einen Owner → 4 Anomalien in einem Schub
     (Dedup-Race), damit ist `escalateAfterCount: 3` der Standardregel „Brute Force → Account einfrieren“ sofort erfüllt;
     Owner `is_frozen=1` für 1 h, jede schreibende Anfrage des Owners → 403 `ACCOUNT_FROZEN` (`s6b-anon-freeze.ts`).
     Beliebig wiederholbar, gilt für jedes Staff-Konto.
- **Auswirkung:** (1) Ein Admin mit einem Nebenrecht sperrt Owner und Admins dauerhaft – mehr, als selbst ein Admin mit
  `users`/`security` darf (dort sind Owner geschützt). Eine Regel `permanent_ban` mit `anomalyType` eines frei auslösbaren
  Ereignisses wirkt wie ein Sperr-Knopf gegen beliebige Konten. (2) Anonyme legen die gesamte Administration
  stundenweise lahm (Owner/Admins können keine Sperren, Einstellungen, Tickets usw. mehr ändern).
- **Ursache:** Die Engine kennt keine Rollen: weder Owner-Schutz noch Hierarchie, und die Strafe trifft das *Zielkonto*
  eines Brute-Force-Angriffs statt des Angreifers. Regeln mit Sperr-Aktionen kann jeder `auto_punishment`-Admin anlegen,
  unabhängig davon, ob er selbst sperren dürfte. Dedup (`createAnomaly`) und Cooldown (`evaluateRule` :76-88) sind
  Check-then-Insert ohne Sperre, deshalb laufen parallele Auswertungen mehrfach durch.
- **Fix:** In `AutoPunishmentEngine.evaluate`/`executeAction` Staff-Konten (`role` admin/owner) nie automatisch bestrafen,
  sondern nur als Anomalie melden (gleiche Regel wie `canActOnAccount` aus AUTHZ-STAFF-1). Regeln mit `freeze`,
  `temp_ban`, `permanent_ban`, `shadow_ban` nur anlegen/ändern lassen, wenn der Aufrufer `users` (bzw. `security`) ebenfalls
  hält oder Owner ist (`admin.ts:828`, `:844`). Brute-Force-Anomalien nicht gegen das Zielkonto vollstrecken (IP statt Konto).
  Dedup/Cooldown atomar machen (Unique-Index auf offene Anomalie je Nutzer/Typ/Zeitfenster bzw. `SELECT … FOR UPDATE` /
  Advisory-Lock). Überschneidet sich mit ATTACK_SURFACE Nr. 15 (Bereich Auth).

### [AUTHZ-STAFF-3] Admin mit nur „settings“ sperrt Owner aus dem Admin-Bereich aus und löscht den Audit-Trail
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Ort:** `server/routes/admin.ts:529-544`; `server/services/settings.ts:61-85`; `server/routes/index.ts:237-251`; `server/db-maintenance/retention.ts:24-28`, `:93-97`
- **Code:**
  ```ts
  // admin.ts:529-538 – jede nicht-readonly Einstellung, Wert ungeprüft
  router.patch("/settings/:id", hasPermission("settings"), async (req, res) => { ... const { value } = req.body; ...
      if (existing.isReadonly) return res.status(403).send("Setting is readonly");
      await SettingsService.set(req, existing.category, existing.key, value);
  // index.ts:242-246 – Allowlist gilt auch für Owner, ohne Ausnahme
  if (allowed.some((a) => a.replace(/^::ffff:/, "") === ip)) return next();
  return res.status(403).json({ error: "Forbidden" });
  ```
- **Angriff:** Admin mit nur `settings` (`s7-settings-allowlist.ts`, `s10-retention.ts`):
  1. `PATCH /api/admin/settings/16` `{value:"<eigene IP>"}` → 200. Danach Owner `GET /api/admin/users` → 403, Owner
     `PATCH /api/admin/settings/16 {value:""}` (Rückgängig) → 403; nur der Angreifer kommt noch in `/api/admin`.
     Owner kann es nur noch direkt in der Datenbank zurücksetzen.
  2. `PATCH /api/admin/settings/<data_retention_days>` `{value:"1"}` → 200. Beim nächsten Retention-Lauf (täglich bzw. 2 min
     nach Start) wird alles gelöscht, was älter als 1 Tag ist: Der Audit-Eintrag `user.delete_account` (aus AUTHZ-STAFF-1,
     für den Test auf 3 Tage gealtert) war nach dem Lauf weg (`count = 0`).
- **Auswirkung:** Ein Admin mit dem Recht „Plattform-Einstellungen“ entzieht allen Owners und Admins den Admin-Bereich
  (Sperren, Gruppen, Einstellungen) und kann die Spuren eigener früherer Admin-Aktionen vernichten. Ebenso schaltet er
  Wartungsmodus, Registrierung oder Session-Timeout für alle.
- **Ursache:** Alle Einstellungen hängen an einer Berechtigung; sicherheitskritische Schlüssel (`admin_ip_allowlist`,
  `data_retention_days`, `session_timeout_minutes`, `maintenance_mode`) sind nicht Owner-vorbehalten, Werte werden nicht
  geprüft (ATTACK_SURFACE Nr. 7), die Allowlist kennt keine Owner-Ausnahme bzw. keinen Selbstaussperr-Schutz.
- **Fix:** Pro Einstellung eine erforderliche Rolle/Berechtigung (Spalte oder feste Liste im `SettingsService`):
  Sicherheits-Schlüssel nur für Owner. `PATCH /settings/:id` prüft Typ/Format je `valueType` und Schlüssel
  (IP-Liste parsen; Mindest-Retention, z. B. ≥ 30 Tage). Eine Allowlist-Änderung nur annehmen, wenn die Adresse des
  aufrufenden Owners enthalten ist.

### [AUTHZ-STAFF-4] Admin-IP-Allowlist deckt nur `/api/admin` ab (Stress-Tests, Reports, Tickets, Inhalte löschen, Communities, WebSocket, Staff-Assets offen) und lässt bei Fehlern durch
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Ort:** `server/routes/index.ts:235-251`; betroffen: `server/routes/security.ts:20,66`, `reports.ts:20,100`, `tickets.ts:71,81-108,214-295`, `posts.ts:367`, `comments.ts:143`, `communities.ts:27`, `server/staff-assets.ts:58-65`, WebSocket `index.ts:327-377`
- **Code:**
  ```ts
  // index.ts:238 – nur dieser Präfix
  app.use("/api/admin", async (req, res, next) => { ...
  // index.ts:247-250 – Fehler → durchlassen
  } catch (err) { logger.error('security', "admin_ip_allowlist check failed", err); return next(); }
  ```
- **Angriff:** Allowlist auf eine Adresse A gesetzt. Admin mit `stress_test, reports, tickets, users` von Adresse B:
  `GET /api/admin/users` → 403 (abgedeckt), aber `GET /api/security/stress-test/available` → 200, `GET /api/reports` → 200,
  `GET /api/tickets/stats` → 200, `GET /api/tickets` → 200 (alle Tickets), `DELETE /api/posts/<fremder Post>` → 204
  (`s7-settings-allowlist.ts`). `POST /api/security/stress-test` (Last auf den Produktionsprozess) liegt ebenso außerhalb.
- **Auswirkung:** Eine gestohlene Admin-Sitzung oder ein Admin außerhalb des freigegebenen Netzes nutzt weiter
  Stress-Tests (DoS des Live-Servers), Report-Auflösung (löscht Inhalte), Ticket-Moderation, globale Inhalts- und
  Community-Rechte. Die Einstellung verspricht „IP addresses allowed to access the admin dashboard“, schützt aber nur einen Teil.
- **Ursache:** Die Allowlist ist an einen URL-Präfix gebunden statt an Staff-Befugnisse; Staff-Rechte stecken auch in
  `/api/security`, `/api/reports`, `/api/tickets`, Content-/Community-Routen, Staff-Assets und WebSocket.
- **Fix:** Die Prüfung in eine Funktion `staffNetworkAllowed(req)` legen und überall dort anwenden, wo Staff-Befugnis
  gewährt wird: `staffOnly`/`isAdmin`/`isOwner`/`hasPermission` (middleware/auth.ts), `userHasPermission`/`canDeleteContent`
  (utils/permissions.ts), `isStaff` (utils/community-access.ts), `isGlobalStaff` (communities.ts), `staffAssetGuard`,
  WebSocket-Upgrade für Staff. Bei Lesefehler der Einstellung ablehnen (fail closed).

### [AUTHZ-STAFF-5] Ticket-Staff schreibt Antworten des Owners und der Ticket-Ersteller um oder löscht sie
- **Schweregrad:** Medium
- **Status:** Bestätigt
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
- **Auswirkung:** Integrität der Support-Kommunikation: Staff mit Nebenrecht legt dem Owner und den Nutzern Aussagen in den
  Mund bzw. entfernt Owner-Entscheidungen, ohne Spur im Ticket (kein Änderungsvermerk, kein Activity-Log bei Edit/Delete).
  Die Oberfläche (`client/src/pages/tickets/TicketDetailPage.tsx`) bietet gar kein Bearbeiten/Löschen an – die Befugnis
  existiert nur in der API.
- **Ursache:** `isStaff` (= Berechtigung `tickets`) gibt Schreibrecht auf jeden nicht-internen Kommentar, ohne Rang des
  Autors und ohne Unterschied zwischen Bearbeiten und Entfernen.
- **Fix:** In `checkCommentAccess`: Bearbeiten nur durch den Autor; Entfernen durch Staff nur für Kommentare von Nicht-Staff
  (bzw. nach `canActOnAccount`), Owner-Kommentare nur durch Owner; Moderations-Löschungen protokollieren (activityLogger)
  und als „entfernt“ markieren statt still zu löschen.

### [AUTHZ-STAFF-6] Report-Auflösung löscht Inhalte von Owners (Owner-Schutz fehlt nur hier)
- **Schweregrad:** Medium
- **Status:** Bestätigt
- **Ort:** `server/routes/reports.ts:114-126` (vgl. `server/utils/permissions.ts:9-14`, `server/services/bulk-action-service.ts:187-189`)
- **Code:**
  ```ts
  // reports.ts:114-126 – löscht ohne Blick auf den Autor
  if (status === "resolved") { ... if (report.discussionId) { await storage.deletePost(report.discussionId); }
      else if (report.postId) { await storage.deletePost(report.postId); } else if (report.commentId) { await storage.deleteComment(report.commentId); }
  ```
- **Angriff:** Admin mit nur `reports` (`s4-tickets-reports.ts`): `DELETE /api/posts/<owner-post>` → 403, `POST /api/admin/bulk/posts`
  → „posts of owners cannot be deleted“. Aber: `POST /api/reports {postId:<owner-post>}` (meldet selbst) → 201, dann
  `PATCH /api/reports/<id> {status:"resolved"}` → 200, `GET /api/posts/<owner-post>` → 404 (gelöscht).
- **Auswirkung:** Die Owner-Schutzregel für Inhalte wird mit zwei Anfragen umgangen; dasselbe Muster löscht beliebige Posts
  und Kommentare anderer Admins (auch solcher mit mehr Rechten).
- **Ursache:** Drei Lösch-Wege mit drei verschiedenen Regeln; `PATCH /api/reports/:id` ruft `storage.deletePost/deleteComment`
  direkt auf, ohne `canDeleteContent`.
- **Fix:** Eine zentrale Funktion `staffDeleteContent(caller, target)` (Autor laden, `canDeleteContent` bzw. Hierarchie aus
  AUTHZ-STAFF-1 anwenden, protokollieren) und von `reports.ts:114-126`, `posts.ts:367`, `comments.ts:143` und
  `bulk-action-service.ts:172-202` nutzen. Bei abgelehntem Löschen den Report nicht als „resolved“ schließen.

### [AUTHZ-STAFF-7] Admin-Rolle ohne jede Gruppenberechtigung löscht fremde Inhalte (auch von Admins mit mehr Rechten) und steuert Communities
- **Schweregrad:** Medium
- **Status:** Bestätigt (Posts/Kommentare); Communities: Verdacht (aus Code, nicht nachgestellt)
- **Ort:** `server/utils/permissions.ts:9-14`; `server/routes/posts.ts:365-369`; `server/routes/comments.ts:142-145`; `server/routes/communities.ts:27`, `:367-370`, `:426-429`, `:482`, `:550`; `server/utils/community-access.ts:5,17,27`
- **Code:**
  ```ts
  // permissions.ts:10-11 – nur Rolle, keine Gruppenberechtigung
  if (requestingUser.role === 'owner') return true;
  if (requestingUser.role === 'admin' && targetUserRole !== 'owner') return true;
  // communities.ts:27
  const isGlobalStaff = (user: any) => user?.role === "admin" || user?.role === "owner";
  ```
- **Angriff:** Admin ohne Gruppe (bekommt auf `/api/admin/reports` 403 PERMISSION_DENIED): `DELETE /api/posts/<post eines Admins
  mit users/groups/security/settings>` → 204, `DELETE /api/posts/<user-post>` → 204, `DELETE /api/comments/<user-kommentar>` → 204,
  `DELETE /api/comments/<kommentar des Admins mit mehr Rechten>` → 204 (`s4-tickets-reports.ts`, `s9b-comment.ts`).
  Laut Code ebenso: Moderatoren ernennen/Mitglieder einladen in jeder Community (`:367`, `:426`), Mitgliederrollen ändern
  inkl. Community-Owner (`:482`), private Communities und Shadow-Inhalte sehen (`community-access.ts`).
- **Auswirkung:** „Keine Gruppe = keine Sonderrechte“ (middleware/auth.ts:72) gilt nicht: jeder Admin-Account – auch einer,
  dem der Owner bewusst keine Rechte gegeben hat – moderiert plattformweit Inhalte und Communities.
- **Ursache:** Content- und Community-Befugnisse hängen an `role`, nicht an einer Gruppenberechtigung (ATTACK_SURFACE Nr. 8).
- **Fix:** In `canDeleteContent` für Nicht-Autoren `userHasPermission(user, "reports")` verlangen (async) und die Hierarchie aus
  AUTHZ-STAFF-1 anwenden; `isGlobalStaff`/`isStaff` für schreibende Community-Aktionen ebenfalls an eine Berechtigung binden.

### [AUTHZ-STAFF-8] Admin mit „security“ sperrt per IP-Ban auch Owner aus (keine Staff-Ausnahme)
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/routes/admin.ts:689-695` (Ziel-Prüfung nur bei `user_id`), `server/middleware/ban-check.ts:76-80`
- **Code:**
  ```ts
  // admin.ts:690 – IP-/Geräte-Bans ohne user_id werden nicht geprüft
  if (body.user_id) { ... if (target.role === "owner") return forbidden(...) }
  // ban-check.ts:78 – gilt für jeden, auch Owner
  if (activeBans.some((b: any) => b.banType === 'ip' && b.ipAddress === ip)) { return res.status(403)... "IP_BANNED" }
  ```
- **Angriff:** Admin mit nur `security`: `POST /api/admin/bans {ban_type:"ip", ip_address:"<Adresse des Owners>", reason:"x"}` → 200;
  Owner danach auf jeder Anfrage 403 `IP_BANNED` (auch `/api/admin/bans`, kann es von dort nicht aufheben); erst ein Owner
  von anderer Adresse hebt es auf (`s7-settings-allowlist.ts`). Voraussetzung: Angreifer kennt die Adresse (Logs zeigen nur
  maskierte IPs; gemeinsames Büro-/VPN-Netz genügt).
- **Auswirkung:** Umgehung des Owner-Schutzes von `createBan`; Aussperren von Owners/Admins im selben Netz.
- **Ursache:** Owner-Schutz existiert nur für Konto-Bans; IP-/Geräte-Bans treffen jeden Request ohne Rollenprüfung.
- **Fix:** In `ban-check.ts` Owner (und nach AUTHZ-STAFF-1 höherrangige Staff) von IP-/Geräte-Bans ausnehmen, oder
  IP-/Geräte-Bans Owner-vorbehalten; beim Anlegen ablehnen, wenn die Adresse zu einer aktiven Owner-Sitzung gehört.

### [AUTHZ-STAFF-9] Shadow-gebannter Admin hebt seinen eigenen Shadow-Ban auf
- **Schweregrad:** Low
- **Status:** Bestätigt
- **Ort:** `server/services/bulk-action-service.ts:116-127`; `server/routes/admin.ts:593-594`, `:778-792`; `admin.ts:201` (`isShadowBanned` am eigenen Konto)
- **Code:**
  ```ts
  // bulk-action-service.ts:118-125 – keine Prüfung auf user.id === performedBy.id
  for (const userId of params.userIds) { ... const revoked = await db.update(bans).set({ isActive: 0, revokedBy: params.performedBy.id, ... })
  ```
- **Angriff:** Owner shadow-bannt einen Admin mit `users` (`bulk/users action:"shadow"`). Der Admin sendet
  `POST /api/admin/bulk/users {user_ids:[<eigene id>], action:"unban"}` → `{"success":1}`; danach `isShadowBanned=0`,
  keine aktive Sperre mehr (`s3-self-escalation.ts`).
- **Auswirkung:** Sanktionen des Owners gegen Staff sind wirkungslos, solange der Betroffene `users` hat.
- **Ursache:** Selbstschutz gibt es nur für Sperren (`SELF_BAN`, `you cannot ban yourself`), nicht für Aufheben/Ändern eigener Sanktionsfelder.
- **Fix:** Mit `canActOnAccount` (AUTHZ-STAFF-1): Aufheben von Sperren und Ändern von `isShadowBanned`/`isFrozen`/`frozenUntil`/`karma`
  am eigenen Konto ablehnen (unban, bulk unban, revoke, PATCH).

---

## Geprüft und sauber

- **Routen-Guards, alle 50 Staff-Routen einzeln** (`matrix.ts`, 16 Rollen je Route): anonym und normaler Benutzer bekommen
  überall `404 {"error":"Not found"}` (`server/routes/index.ts:235`, `middleware/auth.ts:20-26`); Admin ohne Gruppe und mit
  leerer Gruppe überall 403; jeder Ein-Recht-Admin erreicht genau die Routen seines Rechts und sonst 403; Owner alles.
  Zuordnung: `dashboard` → `/stats`; `users` → `/users`, `PATCH/DELETE /users/:id`, `/users/:id/ban|unban`, `/bulk/users`;
  `reports` → `/admin/reports`, `PATCH /admin/reports/:id`, `/bulk/reports`, `/bulk/posts`, `GET/PATCH /api/reports`;
  `logs` → `/logs`, `/logs/export`, `/monitoring/*`; `settings` → `/settings*`; `security` → `/bans*`;
  `auto_punishment` → `/auto-punishments*`; `groups` → `/groups*`; `analytics` → `/analytics/*`; `performance` →
  `/performance/*`; `stress_test` → `/api/security/stress-test*`; `tickets` → `/api/tickets/stats`;
  Owner-only → `/reset-roles`, `DELETE /api/tickets/:id`, `POST /api/tickets/:id/restore`. Keine Route nur mit Rollenprüfung
  (`isAdmin` allein) im Admin-Router (`admin.ts:28` + Guard je Route).
- **Rechte gelten sofort:** `deserializeUser` lädt Benutzer bei jeder Anfrage neu (`server/auth.ts:294-329`), `hasPermission`
  liest die Gruppe frisch (`middleware/auth.ts:59-66`), `permissionsOf` ebenso (`utils/permissions.ts:53-59`).
- **Rollenwechsel nur durch Owner:** `role`/`isAdmin` von Nicht-Owner → 403 (`admin.ts:228-232`), auch am eigenen Konto und
  `isAdmin:1` an Fremden (`s3-self-escalation.ts`); letzter Owner geschützt (`admin.ts:240-245`).
- **Altfeld `isAdmin` (ATTACK_SURFACE Nr. 21):** wird bei jedem Rollenwechsel synchronisiert (`admin.ts:233-237`), nur Owner
  dürfen es setzen, Registrierung/Profil übernehmen es nicht → über die API nicht als Wartungsmodus-Bypass erreichbar.
- **Eigene Gruppe / Gruppeninhalte:** eigene Gruppe ändern → 403 `SELF_GROUP_CHANGE` (`admin-groups.ts:185`, auch über
  `PATCH /users/:id`, `admin.ts:250-255`); Gruppe mit fremden Rechten anlegen/erweitern/bearbeiten/löschen → 403
  `PERMISSION_ESCALATION` (`admin-groups.ts:65,111-114,145`); unbekannte Rechte → 400 (`:27-34`); Owner-Konten → 403 (`:186`).
  Gruppe löschen entzieht Mitgliedern sofort die Rechte (`:151`). Alles nachgestellt (`s3-self-escalation.ts`).
- **Mass Assignment:** `adminUpdateUserSchema` (`shared/schema.ts:635-667`) verwirft `password`, `id`, `createdAt` (nachgestellt:
  200, Felder ignoriert); `updateProfileSchema` (`shared/validation.ts:81-93`) und `insertUserSchema` (`:18-22`) verwerfen
  `role`, `isAdmin`, `adminGroupId`, `verified`, `karma` (nachgestellt: Rolle bleibt `user`).
- **Owner als Ziel:** PATCH/DELETE/Ban/Bulk-Ban gegen Owner → 403 bzw. „owners cannot be banned“ (`admin.ts:223,312,694`,
  `bulk-action-service.ts:71`), Gruppen-Zuweisung an Owner → 403; `canDeleteContent` und `bulkDeletePosts` schützen Owner-Inhalte
  (Ausnahme siehe AUTHZ-STAFF-6).
- **Bulk-Aktionen begrenzt und geschützt:** max. 100 IDs, Duplikate entfernt (`admin.ts:567`), 101 IDs → 400 für alle drei
  Bulk-Routen; Selbstsperre abgelehnt; ohne CSRF-Token 403; Admin-Limiter 200 Anfragen / 15 min je Adresse (429 nach 200,
  `admin.ts:467-473`); jede Bulk-Aktion in `bulk_action_logs` (`s11-bulk.ts`).
- **Gefrorene Admins** können sich nicht selbst auftauen (403 `ACCOUNT_FROZEN`, `ban-check.ts:104-115`).
- **Daten außerhalb der Berechtigung / Datensparsamkeit:** Logs nur mit maskierter IP, ohne User-Agent/E-Mail (`redact.ts:85-111`,
  `admin.ts:460,507`, `monitoring.ts:74,100-109`); Report-Listen ohne bzw. mit maskierter Reporter-IP (`admin.ts:181-186`,
  `reports.ts:18`); Settings-Geheimnisse maskiert (`admin.ts:518-521`), Speichern der Maske überschreibt nicht (`settings.ts:71`);
  Passwort-Hash nie in `/api/admin/users` (`admin.ts:83`). Volle IPs nur im Ban-Register (`security`, bewusst, `admin.ts:640-641`).
- **Interne Ticket-Notizen** nur für Owner: Admin mit `tickets` sieht sie nicht (`support-storage.ts:219,236`,
  `ticket-service.ts:315`, nachgestellt), nur Owner dürfen sie anlegen (`tickets.ts:227-229`). Admin mit `tickets` darf Status nur
  auf `closed` setzen (`tickets.ts:171-176`).
- **Stress-Tests:** eigene Berechtigung, Dauer ≤ 300 s, Intensität als Enum, nur ein Lauf zugleich (`security.ts:13-27`).
  Nicht abgedeckt durch die Allowlist → AUTHZ-STAFF-4.
- **IDs:** `validateIdParams` auf allen Staff-Routern (`admin.ts:30`, `admin-groups.ts:21`, `mod-performance.ts:9`,
  `tickets.ts:15`, `reports.ts:15`).
- **Frontend vs. Server:** Jede im UI per `hasPermission`/`isOwner` versteckte Aktion wird auch serverseitig geprüft (Rollen-Menü
  nur für Owner ↔ `admin.ts:228`; Gruppen-Menü ↔ `admin.ts:250`, Seiten-Sperren in `StaffNav`/`AutoPunishmentPage`/
  `StressTestPage`/`GrowthDashboardPage`/`MonitoringOverview` ↔ Guards). Es gibt keine Prüfung, die nur im Frontend existiert.
  Umgekehrt ist das UI teils strenger als der Server: `client/src/staff/index.tsx:33-37` verlangt für Monitoring, Analytics,
  Performance und Stress-Test die Rolle `owner`, die Navigation (`nav.tsx`) zeigt sie aber Admins mit der Berechtigung (Link
  führt dann auf `/`) – Funktionsfehler, keine Lücke. Das UI bietet Sperren/Löschen auch auf Admin-Zeilen an (passt zum
  Serververhalten aus AUTHZ-STAFF-1); Ticket-Kommentare bearbeiten/löschen gibt es im UI gar nicht (AUTHZ-STAFF-5 nur per API).
- **Gruppe an Nicht-Admin vergeben** (`/groups/assign` an `role=user`, nachgestellt: 200): wirkungslos, solange die Rolle `user`
  ist (`permissionsOf` verlangt `role === "admin"`, `utils/permissions.ts:56`; Aufruf `/api/admin/users` → 404). Die Gruppe darf
  nur Rechte enthalten, die der Vergebende selbst hat; erst eine spätere Beförderung durch einen Owner aktiviert sie.
  Kein eigenes Finding, aber bei einem Fix sinnvoll: `checkGroupAssignment` nur für `role === "admin"` zulassen.

## Nicht geprüft

- **Stress-Tests tatsächlich ausgeführt:** nicht gestartet (würde den gemeinsamen Testhost belasten); Guard und Eingabegrenzen
  nur per Matrix (400/404) und Code geprüft. Laufzeitverhalten (In-Prozess-Last, ATTACK_SURFACE Nr. 17) gehört zum Bereich DoS/Betrieb.
- **WebSocket-Staff-Ereignisse** (`new_report` nur an `reports`-Berechtigte, `reports.ts:71-78`): nur Code gelesen.
- **Community-Befugnisse der Admin-Rolle** (AUTHZ-STAFF-7, zweiter Teil): nur aus dem Code; Community-Routen gehören zum Bereich Social/Content.
- **Phase-0-Kandidat 3** (Verifiziert-Status des Mitarbeiters in Ticket-Systemeinträgen, `ticket-service.ts:30`): betrifft die
  Ticket-Ansicht der Ersteller, nicht die Staff-Autorisierung; nicht nachgestellt.
- **SQLite-Betrieb:** alle Tests gegen Postgres; die Autorisierungslogik ist DB-unabhängig, `retention.ts`/`support-storage.ts`
  haben eigene SQLite-Zweige, die nicht ausgeführt wurden.
- **Owner gegen Owner** (ein Owner stuft einen anderen herab): als gewollte Gleichrangigkeit der Owner nicht bewertet.
