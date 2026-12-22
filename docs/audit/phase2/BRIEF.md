# Phase 2 – Lücken fixen: Anleitung für die Fix-Bahnen

Repo `/home/user/Open-Verse`, Branch `claude/loving-mccarthy-2qremi` (ausgecheckt). Befunde: `SECURITY_AUDIT.md` (SEC-001 … SEC-049),
Einzelberichte mit allen Belegen in `docs/audit/phase1/*.md`, Angriffsfläche `docs/audit/ATTACK_SURFACE.md`.

## Ablauf pro Befund (Reihenfolge innerhalb deiner Bahn: High → Medium → Low)
1. Befund und Belege vollständig lesen; betroffene Dateien vollständig lesen.
2. **Test, der die Lücke zeigt:** `tests/e2e/sec-0XX.test.ts` (node:test, Stil wie `tests/e2e/*.test.ts`, Helfer `tests/e2e/client.ts`).
   Er muss auf dem aktuellen Code **rot** sein (Ausgabe kurz festhalten).
3. **Fix an der Wurzel.** Tritt ein Muster mehrfach auf: zentral lösen (Middleware, Schema, Helper) und alle Vorkommen suchen.
4. Test grün, betroffene bestehende Suiten grün (bei bewusster Verhaltensänderung den alten Test anpassen und im Commit begründen).
5. `npx tsc --noEmit -p . 2>&1 | grep -c "error TS"` darf nicht über 96 steigen.
6. **Ein Commit pro Befund**, nur mit den Dateien dieses Befunds:
   `git commit -m "fix(security): SEC-0XX <kurz, deutsch oder englisch wie bisherige Commits>" -- <pfad1> <pfad2> …`
   (immer mit `-- <pfade>`, nie `git add -A`/`git commit -a`: andere Bahnen arbeiten im selben Verzeichnis).
   Nachrichtentext: was die Lücke war, was der Fix tut, welcher Test sie belegt. Am Ende genau diese zwei Zeilen:
   `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
   `Claude-Session: https://claude.ai/code/session_01EqBuwHyGrBqvhBNDtwn2CN`
   Danach `git push origin claude/loving-mccarthy-2qremi` (bei Fehler `git pull --rebase origin claude/loving-mccarthy-2qremi` ist
   NICHT erlaubt, wenn du fremde uncommittete Änderungen hast — dann einfach später erneut pushen; Netzwerkfehler bis 4× mit 2/4/8/16 s).

## Regeln
- Keine Workarounds: kein `@ts-ignore`, kein `any`, kein leerer `catch`.
- Nur Security-Fixes, kein Refactoring nebenbei (das ist Phase 3).
- **Nicht fragen, sondern entscheiden** – aber: keine Daten löschen, keine destruktive Schema-Änderung (Spalten/Tabellen entfernen,
  Typen ändern), keine Git-History umschreiben. Schema nur additiv (neue Spalten/Indizes/Tabellen per idempotenter Migration).
  Muss ein API-Vertrag brechen, nimm die verträglichste Variante und passe den Client im selben Commit an; schreib es in den Commit.
- Kann ein Befund nicht sinnvoll behoben werden (z. B. nur mit Datenlöschung oder unverhältnismäßig), **nicht** committen, sondern im
  Abschlussbericht als „offen“ mit Grund und Risiko melden.
- **Dateibesitz:** Jede Bahn hat ihre Dateien (siehe Auftrag). Brauchst du eine Änderung in einer fremden Datei, schick eine Nachricht an
  `main` (SendMessage) mit der exakten Änderung; ich leite sie weiter. `shared/*` und `client/public/locales/*` dürfen alle ändern, aber
  committe sie nur, wenn `git diff -- <datei>` ausschließlich deine eigenen Änderungen zeigt (sonst warten und später committen).
  Neue Texte: in **allen sechs Sprachen** eintragen (en, de, es, fr, it, zh; Stil: siehe `docs/I18N.md`), `npm run test:i18n` muss grün sein.
- Keine Secrets ausgeben.

## Testumgebung
- DB: `su postgres -c "psql -h /tmp -p 5434 -c 'create database <DB> template ovbase owner openverse'"` (bei Bedarf neu anlegen).
- Server: `/tmp/claude-0/s/125366839560/scratchpad/audit/run-dev.sh <PORT> <DB>`; stoppen mit
  `kill -- -$(cat /tmp/claude-0/s/125366839560/scratchpad/audit/server-<PORT>.pid)`. Nie `pkill -f`. Der Server lädt deine Änderungen erst
  nach einem Neustart; andere Bahnen ändern gleichzeitig Dateien – startet er wegen deren halbfertiger Datei nicht, kurz warten.
- Tests: `E2E_DATABASE_URL=postgres://openverse:testpw@127.0.0.1:5434/<DB> E2E_BASE_URL=http://127.0.0.1:<PORT> E2E_ADMIN_USER=routeowner
  E2E_ADMIN_PASSWORD='Route-Owner-2026!' npx tsx --test --test-reporter=spec tests/e2e/<datei>`
- Client-Änderungen: `npx vite build` nur, wenn du es für einen Browser-Check brauchst (alle Bahnen teilen `dist/`).

## Abschlussbericht (deine letzte Antwort)
Pro Befund: Stand (behoben / offen mit Grund und Risiko), Commit-Hash, Test-Datei, geänderte Dateien, ggf. geändertes Verhalten oder
API-Vertrag. Dazu: Läufe der betroffenen bestehenden Suiten mit Ergebnis, offene Bitten an andere Bahnen.
