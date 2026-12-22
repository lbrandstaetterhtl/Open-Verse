# Phase 1 – Security-Audit: Anleitung für die Prüfer

Projekt: Open-Verse / Osiris (React + TypeScript, Express, Passport.js, Drizzle ORM; Produktion mit Postgres, optional SQLite).
Repo `/home/user/Open-Verse`, Branch `claude/loving-mccarthy-2qremi`. Es ist ein autorisiertes Audit der eigenen App.

## Regeln
- **Nichts an der App ändern** (server/, client/, shared/, Konfiguration). Nicht committen, nicht pushen, keine Branches wechseln.
- Schreiben darfst du nur deine Ergebnisdatei `docs/audit/phase1/<bereich>.md` und Hilfsskripte im Scratchpad
  `/tmp/claude-0/s/125366839560/scratchpad/phase1/<bereich>/`.
- **Lies jede Datei vollständig, bevor du sie bewertest.** Keine Behauptung ohne Beleg (Datei:Zeile + Code-Ausschnitt).
- **Erfinde keine Findings.** Ist ein geprüfter Bereich sauber, schreib das mit Begründung in den Abschnitt „Geprüft und sauber“.
- **Bestätigt** = du hast den Angriff lokal gegen deinen eigenen Testserver nachgestellt und das Ergebnis gesehen.
  **Verdacht** = aus dem Code abgeleitet, aber nicht nachgestellt (Grund angeben).
- Teste nur lokal gegen deinen eigenen Server und deine eigene Datenbank, nie gegen fremde Systeme.
- **Secrets nie im Klartext ausgeben**, auch nicht im Report (gilt auch für Werte aus Git-History oder Logs; nur Ort und Art nennen).
- Prüfe jeden Endpunkt deines Bereichs einzeln (Liste: `docs/audit/ATTACK_SURFACE.md`, `npx tsx tests/security/routes.ts`).
- Frühere Audit-Runden stehen in `docs/SECURITY_AUDIT.md` und `docs/audit/attacks/`. Viel wurde schon behoben.
  Melde nur, was im **aktuellen** Code noch besteht; ein schon behobener Punkt gehört nicht in die Findings.

## Testumgebung
- Eigene DB anlegen: `su postgres -c "psql -h /tmp -p 5434 -c 'create database <DB> template ovbase owner openverse'"`
- Server starten: `/tmp/claude-0/s/125366839560/scratchpad/audit/run-dev.sh <PORT> <DB>` (TypeScript-Quellen im Produktionsmodus,
  `TRUST_PROXY=true`, Owner `routeowner` / Passwort `Route-Owner-2026!`). Stoppen: `kill -- -$(cat /tmp/claude-0/s/125366839560/scratchpad/audit/server-<PORT>.pid)`.
  Nie `pkill -f`. DB-Zugriff: `su postgres -c "psql -h /tmp -p 5434 -d <DB> -c '...'"`.
- Hilfen für Anfragen: `tests/e2e/client.ts` (Client mit Cookies + CSRF + eigener X-Forwarded-For), `tests/e2e/helpers/*`,
  `tests/attacks/helpers/*`. Bestehende Suiten zeigen, wie Benutzer, Admins mit einzelnen Berechtigungen, Gruppen usw. angelegt werden.

## Format pro Finding (Markdown, deutsch)

```
### [<BEREICH>-<n>] Titel
- **Schweregrad:** Critical / High / Medium / Low
- **Status:** Bestätigt / Verdacht
- **Ort:** Datei:Zeile
- **Code:** relevanter Ausschnitt (kurz)
- **Angriff:** konkrete Schritte (Rolle des Angreifers: anonym / Benutzer / gebannter Benutzer / Admin mit Berechtigung X / ...)
- **Auswirkung:** was der Angreifer erreicht
- **Ursache:** warum die Lücke existiert
- **Fix:** Lösung an der Wurzel (zentral, wenn das Muster mehrfach vorkommt; alle Vorkommen nennen)
```

Schweregrad: Critical = Übernahme/Ausführung/Absturz durch Anonyme; High = Konto-Übernahme, Rechteausweitung, fremde private Daten,
gespeichertes XSS; Medium = begrenzte Lecks/IDOR/DoS durch angemeldete Nutzer; Low = Härtung.

Ergebnisdatei: zuerst die Findings, absteigend nach Schweregrad, dann „Geprüft und sauber“ (je Punkt eine Zeile mit Beleg),
dann „Nicht geprüft“ (mit Grund). Am Ende deiner Antwort: Anzahl je Schweregrad und Status, Liste der IDs mit Titel.
