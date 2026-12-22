# Audit-Fortschritt

Stand der Arbeit am Auftrag „Security-Audit, Vereinfachung, Struktur“. Diese Datei wird nach jedem Schritt aktualisiert, damit die Arbeit nach einer Unterbrechung nahtlos weitergeht.

Branch: `claude/loving-mccarthy-2qremi` (neu von `main` nach dem Merge von PR 20).

## Phasen

| Phase | Stand |
|---|---|
| 0 – Ausgangslage | fertig |
| 1 – Security-Audit | fertig: 49 Befunde in `SECURITY_AUDIT.md` (2 High, 18 Medium, 29 Low; 42 bestätigt, 7 Verdacht) |
| 2 – Lücken fixen | in Arbeit |
| 3 – Code kürzen und neu schreiben | offen |
| 4 – Struktur und Stil | offen |
| 5 – Kommentare | offen |
| 6 – Verifikation | offen |

## Phase 0 – Ausgangslage (2026-12-22)

Gemessen auf `main` = `d541b54`, lokale Testdatenbank (Postgres 16), Server aus den TypeScript-Quellen im Produktionsmodus.

| Prüfung | Ergebnis |
|---|---|
| `npm run build` | OK |
| `npx tsc --noEmit` | 96 Fehler (alle schon vorhanden) |
| `npm run lint` (ESLint 9) | läuft nicht: `.eslintrc.json` ist das alte Format, ESLint 9 braucht `eslint.config.js` |
| `npm run lint:strict` (oxlint) | 183 Fehler, 393 Warnungen |
| `npm run test:unit` | 35/35 |
| `npm run test:i18n` | 30/30 |
| API- und Angriffs-Suiten (20 Dateien) | 1355 Tests, 3 rot (bekannt und bewusst offen: ATK-AUTH-2, ATK-AUTH-16 ×2), 3 todo |
| Browser: `tests/browser/forms.test.mjs` | 79/79 |
| Browser: `tests/attacks/xss.browser.attack.mjs` | 9/9 |
| Browser: `tests/browser/staff-bundle.test.mjs` | 1/1 (5 Prüfungen) |

Code-Umfang: Server 94 Dateien / 17 870 Zeilen, Client 163 / 24 160, `shared` 4 / 902, Tests 45 / 14 977; 92 Abhängigkeiten, 29 Dev-Abhängigkeiten.

Abdeckung kritischer Abläufe (Testnamen): Login 30, Sitzung/Logout 29, Rollen/Rechte 55, Beiträge 80, Sperren 50, Admin 55, Nachrichten 17, **Tickets 9** → Tickets und Nachrichten werden vor dem Audit mit eigenen Tests abgesichert.

### Neue Tests für kritische Abläufe

| Datei | Tests | Inhalt |
|---|---|---|
| `tests/e2e/flows.tickets.test.ts` | 32 grün, 2 todo | Anlegen, Sichtbarkeit, fremde Tickets, Kommentare, interne Notizen, Status, Zuweisung, Löschen/Wiederherstellen |
| `tests/e2e/flows.messages.test.ts` | 15 grün | Senden, Lesestatus, Paging, Isolation, Folgen-Pflicht, gesperrte/eingefrorene/shadow-gebannte Absender |
| `tests/e2e/flows.roles.test.ts` | 8 grün, 1 todo | Rollenwechsel in laufender Sitzung, letzter Owner, Selbstschutz, Freeze-Ablauf, Moderation |

Kandidaten für das Audit (als `test.todo` markiert, noch nicht behoben):
1. Ein Admin mit nur der Berechtigung `users` kann Admins mit mehr Rechten einfrieren, sperren, ändern und löschen (`server/routes/admin.ts:223`, `:312`, `:694`).
2. Ein Admin mit Ticket-Berechtigung kann Antworten des Owners umschreiben und löschen (`server/services/ticket-service.ts:316`).
3. Ticket-Ersteller sehen bei Systemeinträgen den Verifiziert-Status des handelnden Mitarbeiters (`server/services/ticket-service.ts:30`).
4. UI: Auf eigenen Beiträgen wird „Melden“ angezeigt, obwohl der Server das Melden eigener Inhalte ablehnt.
5. UI Handy: Das Formular „Ticket erstellen“ läuft rechts über den Bildschirmrand hinaus (390 px Breite).

## Offen / nächste Schritte

- Phase 2: Befunde in Reihenfolge High → Medium → Low beheben (Test, Fix, grüner Test, ein Commit je Befund). Stand je Befund unten.

## Phase 2 – Stand je Befund

| ID | Schweregrad | Stand | Commit |
|---|---|---|---|
