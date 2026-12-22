# Angriffsfläche (Attack Surface) – Open-Verse / Osiris

Stand: Branch `claude/loving-mccarthy-2qremi`, Inventar aus dem Quelltext erstellt (Express + Passport + Drizzle,
PostgreSQL bzw. optional SQLite, React-Client). Jede Zeile wurde am Code geprüft; Fundstellen als `datei:zeile`
relativ zum Repository-Wurzelverzeichnis. Dieses Dokument enthält **keine Bewertungen oder Empfehlungen**; nur die
Liste „Auffälligkeiten“ am Ende nennt Stellen, die das Audit genauer ansehen sollte.

Inhalt:

1. [Endpunkte](#1-endpunkte) (globale Middleware, HTTP-Routen, Routen außerhalb der Routen-Inventur)
2. [Uploads](#2-uploads)
3. [WebSocket](#3-websocket)
4. [Externe Requests](#4-externe-requests)
5. [Zeitgesteuerte Jobs](#5-zeitgesteuerte-jobs)
6. [Umgebungsvariablen](#6-umgebungsvariablen)
7. [Datenspeicher](#7-datenspeicher)
8. [Auffälligkeiten](#8-auffälligkeiten)

---

## 1. Endpunkte

### 1.1 Globale Middleware (Reihenfolge der Registrierung)

Die Reihenfolge ergibt sich aus `server/index.ts` (vor dem asynchronen Start) und `registerRoutes()` in
`server/routes/index.ts` (während des Starts, nach Migrationen und Seeds).

| # | Middleware | Geltungsbereich | Wirkung | Datei:Zeile |
|---|---|---|---|---|
| 1 | `compression()` | alle Requests | gzip/deflate der Antworten | `server/index.ts:23` |
| 2 | `trust proxy` | Express-Setting | `TRUST_PROXY=true` → `loopback, linklocal, uniquelocal`; Zahl → Hop-Anzahl; sonst Liste; ungesetzt/`false` → kein Proxy vertraut. Bestimmt `req.ip`, `req.secure`, Rate-Limit-Schlüssel, IP-Bans | `server/index.ts:31-36` |
| 3 | `helmet()` | alle Requests | CSP: `default-src 'self'`; `img-src 'self' data: blob:`; `media-src 'self' data: blob:`; `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com`; `font-src 'self' data: https://fonts.gstatic.com`; `script-src 'self'` (bei `NODE_ENV=development` zusätzlich `'unsafe-inline' 'unsafe-eval'`); `connect-src 'self' ws://<Host> wss://<Host>` (Host aus `Host`-Header, per Regex `safeHost` geprüft); `frame-ancestors 'none'`; `object-src 'none'`; `upgrade-insecure-requests` aus. `crossOriginEmbedderPolicy: false`, **`hsts: false`**, `Referrer-Policy: strict-origin-when-cross-origin`; übrige helmet-Standardheader | `server/index.ts:39-67` |
| 4 | `cors()` | alle Requests inkl. `OPTIONS`-Preflight | `origin` nur zurückgespiegelt, wenn `isAllowedOrigin` (gleicher Host wie `Host`-Header oder in `CORS_ORIGINS`; `null`/nicht-http(s) nie), `credentials: true` | `server/index.ts:70-73`, `server/utils/origins.ts:9-27` |
| 5 | `express.json({ limit: "1mb" })` | alle Requests | einziger Body-Parser (kein `urlencoded`, kein `text`); Fehler → `globalErrorHandler` (400 `INVALID_JSON` / 413 `PAYLOAD_TOO_LARGE`) | `server/index.ts:75`, `server/middleware/error-handler.ts:70-71` |
| 6 | `/uploads` statisch | `/uploads/*` | eigene Header + `express.static` (siehe Abschnitt 2); **vor** Session, Ban-Check, Rate-Limit und Request-Logger | `server/index.ts:89-109` |
| 7 | `GET /api/health` | nur dieser Pfad | Antwort `{"status":"ok"}`; vor Rate-Limit, DB-Health-Check und Logger | `server/index.ts:114-116` |
| 8 | `requestLoggerMiddleware` | alle folgenden Requests | `X-Request-ID`-Header; schreibt Methode, Pfad, Status, Dauer, `userId`, IP, gekürzten User-Agent nach `access.log` (statische Endungen ausgenommen) | `server/index.ts:120`, `server/middleware/request-logger.ts:18-57` |
| 9 | DB-Health-Check | `/api/*` und Nicht-API-Pfade ohne `.` | `DbHealthService.checkHealth()` (30 s Cache); bei Fehler 503 JSON bzw. statische HTML-Seite | `server/routes/index.ts:62-84`, `server/services/db-health.ts:21-84` |
| 10 | `Permissions-Policy` | alle folgenden Requests | `camera=(), microphone=(), geolocation=(), interest-cohort=()` | `server/routes/index.ts:89-95` |
| 11 | `app.disable('x-powered-by')` | Setting | – | `server/routes/index.ts:96` |
| 12 | `apiLimiter` | `/api/*` | 1000 Requests / 15 min / `req.ip`, In-Memory-Store, keine `X-RateLimit-*`-Header | `server/routes/index.ts:125-132` |
| 13 | `express-session` (`sessionParser`) | nur `/api/*` und Staff-Asset-Pfade (`needsSession`) | Store: `storage.sessionStore`; `resave: false`, `saveUninitialized: false`; Cookie (Standardname `connect.sid`) `httpOnly`, `sameSite: 'lax'`, `secure: true` bei `REQUIRE_HTTPS=true` sonst `'auto'`, `maxAge` 24 h | `server/routes/index.ts:104-120,139`, `server/auth.ts:181-185` |
| 14 | `passport.initialize()` | alle Requests | – | `server/auth.ts:186` |
| 15 | `passport.session()` | wie 13 | `deserializeUser`: Benutzer laden, `authStamp` gegen `passwordStamp(user.password)` prüfen, `isAccountBanned`, Admin-Gruppe anhängen, Passwort-Hash entfernen | `server/auth.ts:187,294-334` |
| 16 | Idle-Timeout | Requests mit eingeloggter Session | Setting `security.session_timeout_minutes` (0 = aus, min. 5); `lastSeen` max. einmal pro Minute aktualisiert | `server/auth.ts:190-206` |
| 17 | `staffAssetGuard` | `/assets/staff-*`, `/src/staff/*`, `/locales/<lng>/<ns>.json` mit nicht-öffentlichem Namespace | 404 `text/plain` für Nicht-Staff; sonst `Vary: Cookie` und Freigabe-Flag | `server/routes/index.ts:143`, `server/staff-assets.ts:17,33-40,60-67` |
| 18 | `banCheckMiddleware` | **alle** Pfade (auch statische Dateien) außer `/api/logout` | aktive Bans per IP (`req.ip`), Geräte-Cookie `ov_device`, `userId`: IP → 403 `IP_BANNED`, `hardware` → 403 `DEVICE_BANNED`, `account` → 403 `ACCOUNT_BANNED`, `shadow` → `req.isShadowBanned`; eingefrorene Konten: nur GET/HEAD; abgelaufenes Freeze wird zurückgesetzt; bei DB-Fehler `next()` | `server/routes/index.ts:146`, `server/middleware/ban-check.ts:52-129` |
| 19 | `monitoringMiddleware` | alle (Auswertung nur `/api/*` außer `/api/health`) | `api_response_time`/`api_error`-Metriken; Activity-Log `security.suspicious_request` (401) bzw. `security.auth_bypass_attempt` (403) für eingeloggte Aufrufer | `server/routes/index.ts:149`, `server/middleware/monitoring.ts:6-59` |
| 20 | `slowQueryMiddleware` | `/api/*` | Request > 2 s → Warnung + Activity-Log `system.error` | `server/routes/index.ts:150`, `server/middleware/monitoring.ts:61-84` |
| 21 | Wartungsmodus | `/api/*` außer `/api/public/settings` | Setting `general.maintenance_mode`: `/api/register` → 503; `/api/login`, `/api/logout`, `/api/user`, `/api/csrf-token` erlaubt; sonst nur `user.isAdmin` oder Rolle `admin`/`owner` | `server/routes/index.ts:154-194` |
| 22 | `GET /api/csrf-token`, `GET /api/public/settings` | – | vor der CSRF-Prüfung registriert | `server/routes/index.ts:198-224` |
| 23 | `validateCsrf` | `/api/*`, alle Methoden außer GET/HEAD/OPTIONS | Header `X-CSRF-Token` muss gleich `session.csrfToken` sein, sonst 403 `CSRF_INVALID` + Security-Log | `server/routes/index.ts:227`, `server/auth.ts:52-69` |
| 24 | `registerAuthRoutes` | Auth-/Profil-Routen | siehe Tabelle 1.2 | `server/routes/index.ts:230`, `server/auth.ts:338-692` |
| 25 | `staffOnly` | `/api/admin`, `/api/security`, `/api/monitoring` | Nicht-Staff (auch anonym) → 404 `{"error":"Not found"}` | `server/routes/index.ts:235`, `server/middleware/auth.ts:20-26` |
| 26 | Admin-IP-Allowlist | nur `/api/admin/*` | Setting `security.admin_ip_allowlist` (leer = aus); Vergleich mit `req.ip`; Fehler beim Lesen → `next()` | `server/routes/index.ts:238-251` |
| 27 | Feature-Router | siehe Tabellen | Router-weite Middleware: `aiLimiter` (`server/routes/ai.ts:28`), `isAdmin` (`server/routes/admin.ts:28`), Admin-Limiter ab `server/routes/admin.ts:467`, `hasPermission(...)` per `router.use` (`server/routes/admin-groups.ts:20`, `server/routes/monitoring.ts:14`, `server/routes/analytics.ts:12`), `validateIdParams` (`server/utils/params.ts:17-24`: ungültige IDs → 404) | `server/routes/index.ts:297-317` |
| 28 | `/api`-Fallback | alle übrigen `/api/*` | 404 `{"error":"Not found"}` | `server/routes/index.ts:320` |
| 29 | `globalErrorHandler` | Fehler aus den vorher registrierten Schichten | Multer/Busboy/JSON-Fehler → 4xx; sonst 500 mit `requestId`, ohne Meldung/Stack | `server/index.ts:244`, `server/middleware/error-handler.ts:7-76` |
| 30 | Client-Auslieferung | alle übrigen Pfade | Produktion: `serveStatic` (`server/vite.ts:100-153`); `NODE_ENV=development`: Vite-Middleware (`server/vite.ts:44-97`) | `server/index.ts:248-252` |

Weitere globale Limits und Schutzmechanismen:

| Mechanismus | Wert | Datei:Zeile |
|---|---|---|
| `authLimiter` (POST `/api/login`) | 20 / 15 min / IP | `server/auth.ts:340-346` |
| `strictAuthLimiter` (POST `/api/register`) | 5 / h / IP | `server/auth.ts:357-363` |
| `passwordChangeLimiter` (PATCH `/api/profile/password`) | 5 / h / IP | `server/auth.ts:349-355` |
| `loginFailures` (pro Benutzername, In-Memory) | 20 Fehlversuche / 15 min → 429 | `server/auth.ts:114,512-521` |
| `passwordFailures` (pro Konto) | 5 / h | `server/auth.ts:116,661-663` |
| `emailConflicts` (pro Konto, E-Mail-Änderung auf belegte Adresse) | 5 / h | `server/auth.ts:119,617-625` |
| `aiLimiter` (`/api/ai/*`) | 50 / min / IP | `server/routes/ai.ts:19-28` |
| Admin-Limiter (Admin-Router ab Zeile 467) | 200 / 15 min / IP | `server/routes/admin.ts:467-473` |
| Post-Cooldown (pro Benutzer, atomar mit Insert) | Setting `content.post_cooldown_seconds`, Standard 30 s | `server/routes/posts.ts:188-203` |
| Stress-Test-Sperre | ein Lauf gleichzeitig (Prozessvariable `running`) | `server/routes/security.ts:18,27,32,61` |
| Body-Limit JSON | 1 MB | `server/index.ts:75` |
| Upload-Limits | siehe Abschnitt 2 | `server/utils/file-upload.ts:171,204,238` |

Alle Rate-Limiter nutzen den Standard-Memory-Store von `express-rate-limit` (pro Prozess, nicht geteilt).

### 1.2 HTTP-Routen

Legende:

- **Auth**: `anonym` = keine Anmeldung nötig (eingeloggte Benutzer werden ggf. berücksichtigt); `angemeldet` = Session
  mit Benutzer; `Staff` = Rolle `admin` oder `owner` (Nicht-Staff erhält 404 wie für eine unbekannte Route);
  `Owner` = Rolle `owner`.
- Für **alle** Routen außer `GET /api/health` gilt zusätzlich `apiLimiter` (1000/15 min/IP), für alle Nicht-GET-Routen
  `validateCsrf`, für alle Routen der Ban-Check und (außer `/api/public/settings`) der Wartungsmodus. Die Spalte
  „Limiter“ nennt nur zusätzliche Limiter.
- `hasPermission(p)` (`server/middleware/auth.ts:51-78`): Nicht-Staff → 404; Owner immer erlaubt; Admin nur, wenn die
  Berechtigung `p` in der JSON-Liste seiner Admin-Gruppe steht, sonst 403 `PERMISSION_DENIED`.
- `isAuthenticated` (`server/middleware/auth.ts:42-45`) → 401 `Unauthorized`. `isOwner` (`server/middleware/auth.ts:35-40`)
  → Nicht-Staff 404, Admin 403.
- Pfadparameter mit `validateIdParams` akzeptieren nur `^[1-9]\d{0,9}$` ≤ 2 147 483 647 (`server/utils/params.ts:6-11`).
- `parsePagination` (`server/utils/pagination.ts:4-14`): `limit` auf [1, max] (Standard 50/max 100, falls nicht anders
  angegeben), `offset` auf [0, 1 000 000].

#### 1.2.1 Basis, Auth und Profil (`server/index.ts`, `server/routes/index.ts`, `server/auth.ts`)

| # | Methode | Pfad | Auth | Rolle/Recht (Ort) | Eingaben (Validierung) | Limiter | Datei:Zeile |
|---|---|---|---|---|---|---|---|
| 1 | GET | `/api/health` | anonym | – | keine | **keiner** (vor `apiLimiter`) | `server/index.ts:114` |
| 2 | GET | `/api/csrf-token` | anonym | – | keine; legt Session + `csrfToken` an | – | `server/routes/index.ts:198` |
| 3 | GET | `/api/public/settings` | anonym | – | keine; liefert `site_name`, `maintenance_mode`, `registration_enabled`, `site_description` | – | `server/routes/index.ts:205` |
| 4 | GET | `/api/feed/communities` | angemeldet | inline `req.isAuthenticated()` (`server/routes/index.ts:254`); Sichtbarkeit `filterVisiblePosts` | Query `limit`, `offset` (`parsePagination`) | – | `server/routes/index.ts:253` |
| 5 | POST | `/api/register` | anonym | Setting `users.registration_enabled` inline (`server/auth.ts:367`); im Wartungsmodus 503 | Body `insertUserSchema` (`shared/validation.ts:18-22`: `username` 3–30 `[a-zA-Z0-9_.-]`, `email` ≤254, `password` 8–128 ohne gängige Passwörter); `INITIAL_OWNER_USERNAME` reserviert (`server/auth.ts:130-133`) | `strictAuthLimiter` | `server/auth.ts:365` |
| 6 | POST | `/api/login` | anonym | `LocalStrategy`: Passwort, `isAccountBanned` (`server/auth.ts:211-288`) | Body `username`, `password`: **unvalidiert** (passport-local; `loginSchema` wird nicht verwendet); Kontoschlüssel `accountKey` (`server/auth.ts:126`) | `authLimiter` + `loginFailures` | `server/auth.ts:511` |
| 7 | POST | `/api/logout` | anonym | keine (auch vom Ban-Check ausgenommen) | kein Body | – | `server/auth.ts:558` |
| 8 | GET | `/api/user` | angemeldet | inline `req.isAuthenticated()` (`server/auth.ts:588`) | keine; Antwort `toSelfUser` | – | `server/auth.ts:587` |
| 9 | PATCH | `/api/profile` | angemeldet | inline (`server/auth.ts:597`) | Body `updateProfileSchema` (`shared/validation.ts:81-93`: `username`, `email`, `displayName`, `bio`, `location`, `website`, `avatarUrl`, `coverUrl`, `profilePictureUrl`, `isPrivate`); Bild-URLs nur `^/uploads/[\w.-]+$` oder unverändert (`server/auth.ts:630-636`) | `emailConflicts` (bei E-Mail-Änderung) | `server/auth.ts:596` |
| 10 | PATCH | `/api/profile/password` | angemeldet | inline (`server/auth.ts:655`); aktuelles Passwort | Body `updatePasswordSchema` (`shared/validation.ts:94-97`: `currentPassword` 1–1024, `newPassword`) | `passwordChangeLimiter` + `passwordFailures` | `server/auth.ts:654` |

#### 1.2.2 KI (`/api/ai`, `server/routes/ai.ts`)

| # | Methode | Pfad | Auth | Rolle/Recht (Ort) | Eingaben (Validierung) | Limiter | Datei:Zeile |
|---|---|---|---|---|---|---|---|
| 11 | POST | `/api/ai/generate` | angemeldet | `isAuthenticated`; Setting `content.ai_generation_enabled` inline (`server/routes/ai.ts:35`) | Body `generateSchema` (`server/routes/ai.ts:9-14`: `topic` 1–500, `language` `^[A-Za-z\u00C0-\u024F -]{2,30}$`, `imageContext` String ≤ 15 000 000 oder null – praktisch durch 1 MB JSON-Limit begrenzt) | `aiLimiter` | `server/routes/ai.ts:33` |

#### 1.2.3 Posts (`/api/posts`, `server/routes/posts.ts`; `validateIdParams(["id","postId"])` Zeile 39)

| # | Methode | Pfad | Auth | Rolle/Recht (Ort) | Eingaben (Validierung) | Limiter | Datei:Zeile |
|---|---|---|---|---|---|---|---|
| 12 | GET | `/api/posts` | anonym | Sichtbarkeit `canViewCommunity`/`filterVisiblePosts` (`server/routes/posts.ts:302,319`) | Query `category` (Komma-Liste, Whitelist `POST_CATEGORIES`), `communityId` (`parseId`), `limit`, `offset` (≤1 000 000); Arrays/Objekte → 400 (`nonStringQuery`, Zeile 90) | – | `server/routes/posts.ts:288` |
| 13 | POST | `/api/posts` | angemeldet | `isAuthenticated`; Community: sichtbar, Mitglied, nicht gebannt (Staff ausgenommen) inline (`server/routes/posts.ts:121-140`); Profanity-Filter `checkContent` (Zeile 143) | JSON oder Multipart; Body `createPostSchema` (`server/routes/posts.ts:51-60`: `title` ≤300, `content` ≤20 000, `category` Enum, `communityId`); Datei: beliebiger Feldname via `receivePostMedia` (Zeile 73) | Post-Cooldown | `server/routes/posts.ts:102` |
| 14 | GET | `/api/posts/:id` | anonym | `canViewPost` (`server/routes/posts.ts:241`) | `id` | – | `server/routes/posts.ts:235` |
| 15 | DELETE | `/api/posts/:id` | angemeldet | `canViewPost` + `canDeleteContent` inline (`server/routes/posts.ts:363-369`; Regel `server/utils/permissions.ts:9-14`: Owner alles, Admin alles außer Owner-Inhalte, sonst nur Autor) | `id` | – | `server/routes/posts.ts:357` |
| 16 | POST | `/api/posts/:id/save` | angemeldet | `canViewPost` (`server/routes/posts.ts:396`) | `id` | – | `server/routes/posts.ts:392` |
| 17 | DELETE | `/api/posts/:id/save` | angemeldet | keine (löscht nur eigene Zeile) | `id` | – | `server/routes/posts.ts:404` |
| 18 | POST | `/api/posts/:id/react` | angemeldet | `canInteractWithPost` (`server/routes/posts.ts:425`) | `id`; Body `isLike` (inline `typeof === 'boolean'`, Zeile 419) | – | `server/routes/posts.ts:413` |
| 19 | GET | `/api/posts/:postId/comments` | anonym | `canViewPost` (`server/routes/posts.ts:475`), `filterShadowHidden` | `postId`; Query `limit`, `offset` (Standard/Max 1000) | – | `server/routes/posts.ts:472` |

#### 1.2.4 Kommentare (`/api/comments`, `server/routes/comments.ts`; `validateIdParams(["id"])` Zeile 14)

| # | Methode | Pfad | Auth | Rolle/Recht (Ort) | Eingaben (Validierung) | Limiter | Datei:Zeile |
|---|---|---|---|---|---|---|---|
| 20 | POST | `/api/comments` | angemeldet | `canInteractWithPost` (`server/routes/comments.ts:30`); kein Profanity-Filter | Body `insertCommentSchema` (`shared/validation.ts:125-128`: `content` 1–10 000, `postId`) | – | `server/routes/comments.ts:21` |
| 21 | POST | `/api/comments/:id/like` | angemeldet | `canInteractWithPost` (`server/routes/comments.ts:93`) | `id` | – | `server/routes/comments.ts:84` |
| 22 | DELETE | `/api/comments/:id` | angemeldet | `canViewPost` + `canDeleteContent` (`server/routes/comments.ts:140-145`) | `id` | – | `server/routes/comments.ts:133` |

#### 1.2.5 Communities (`/api/communities`, `server/routes/communities.ts`; `validateIdParams(["id","userId","reportId"])` Zeile 15, `slug`-Prüfung Zeile 16-21)

„Mod“ = Community-Mitglied mit Rolle `owner` oder `moderator` (Community-Rolle, nicht Site-Rolle), jeweils inline geprüft.

| # | Methode | Pfad | Auth | Rolle/Recht (Ort) | Eingaben (Validierung) | Limiter | Datei:Zeile |
|---|---|---|---|---|---|---|---|
| 23 | GET | `/api/communities` | anonym | keine (auch private Communities) | keine (Storage-Standard 50) | – | `server/routes/communities.ts:29` |
| 24 | POST | `/api/communities` | angemeldet | Karma ≥ 200 außer Site-Staff inline (`server/routes/communities.ts:46-52`) | Body `insertCommunitySchema.omit({creatorId, slug})` (`shared/validation.ts:35-49`: `name` 3–100, `description` ≤1000, `imageUrl` http(s)-URL ≤2048 oder `/uploads/…`, `allowedCategories`, `isPrivate`) | – | `server/routes/communities.ts:39` |
| 25 | GET | `/api/communities/:slug` | anonym | keine (auch private Communities; Mitglieds-/Anfragestatus für Eingeloggte) | `slug` ≤200, keine Steuerzeichen | – | `server/routes/communities.ts:107` |
| 26 | POST | `/api/communities/:id/join` | angemeldet | nicht Community-gebannt (Zeile 142); privat → Beitrittsanfrage, nach Ablehnung 7 Tage Sperre | `id` | – | `server/routes/communities.ts:134` |
| 27 | POST | `/api/communities/:id/leave` | angemeldet | Mitglied, nicht Community-Owner (Zeile 204-209) | `id` | – | `server/routes/communities.ts:199` |
| 28 | GET | `/api/communities/:id/requests` | angemeldet | Mod (Zeile 234-237) | `id` | – | `server/routes/communities.ts:229` |
| 29 | POST | `/api/communities/:id/requests/:userId/approve` | angemeldet | Mod (Zeile 254-257); Ziel nicht gebannt; offene Anfrage nötig | `id`, `userId` | – | `server/routes/communities.ts:247` |
| 30 | POST | `/api/communities/:id/requests/:userId/decline` | angemeldet | Mod (Zeile 295-298) | `id`, `userId` | – | `server/routes/communities.ts:288` |
| 31 | DELETE | `/api/communities/:id/members/:userId` | angemeldet | Mod; Owner nicht entfernbar; Moderator nicht durch Moderator (Zeile 317-334) | `id`, `userId` | – | `server/routes/communities.ts:311` |
| 32 | POST | `/api/communities/:id/moderators` | angemeldet | Community-Owner oder Site-Staff (Zeile 366-371) | `id`; Body `userId` (`parseId`, Zeile 359) | – | `server/routes/communities.ts:356` |
| 33 | POST | `/api/communities/:id/invite` | angemeldet | Mod oder Site-Staff (Zeile 425-431); fügt direkt als Mitglied hinzu | `id`; Body `userId` (`parseId`, Zeile 418) | – | `server/routes/communities.ts:415` |
| 34 | PATCH | `/api/communities/:id/members/:userId/role` | angemeldet | Community-Owner oder Site-Staff (Zeile 479-484); letzter Owner geschützt | `id`, `userId`; Body `role` ∈ `member`/`moderator`/`owner` (inline, Zeile 475) | – | `server/routes/communities.ts:468` |
| 35 | GET | `/api/communities/:id/members` | angemeldet | `canViewCommunity` (Zeile 514) | `id` | – | `server/routes/communities.ts:508` |
| 36 | GET | `/api/communities/:id/bans` | angemeldet | Mod (Zeile 530-533) | `id` | – | `server/routes/communities.ts:525` |
| 37 | GET | `/api/communities/:id/reports` | angemeldet | Mod (Zeile 560-563); `communityReportView` entfernt IP, für Nicht-Staff auch Melder/Bearbeiter (Zeile 547-553) | `id` | – | `server/routes/communities.ts:555` |
| 38 | PATCH | `/api/communities/:id/reports/:reportId` | angemeldet | Mod (Zeile 584-587); Report muss zur Community gehören (Zeile 589-592) | `id`, `reportId`; Body `status` ∈ `pending`/`resolved`/`rejected` (inline, Zeile 580) | – | `server/routes/communities.ts:573` |
| 39 | POST | `/api/communities/:id/ban` | angemeldet | Mod (Zeile 619-622); nicht selbst, nicht Owner, Moderator nicht durch Moderator | `id`; Body `userId` (`parseId`), `reason` (Steuerzeichen entfernt, ≤500, Zeile 608-610) | – | `server/routes/communities.ts:602` |
| 40 | DELETE | `/api/communities/:id/ban/:userId` | angemeldet | Mod (Zeile 664-667) | `id`, `userId` | – | `server/routes/communities.ts:658` |

#### 1.2.6 Reports (`/api/reports`, `server/routes/reports.ts`; `validateIdParams(["id"])` Zeile 15)

| # | Methode | Pfad | Auth | Rolle/Recht (Ort) | Eingaben (Validierung) | Limiter | Datei:Zeile |
|---|---|---|---|---|---|---|---|
| 41 | GET | `/api/reports` | Staff | `hasPermission("reports")` | keine; Antwort ohne `ipAddress` | – | `server/routes/reports.ts:20` |
| 42 | POST | `/api/reports` | angemeldet | Ziel sichtbar (`canViewPost`), nicht eigener Inhalt (Zeile 35-53); ein offener Report je Ziel | Body `insertReportSchema` (`shared/validation.ts:131-142`: `reason` 1–1000, genau eins von `postId`/`commentId`/`discussionId`) | – | `server/routes/reports.ts:28` |
| 43 | PATCH | `/api/reports/:id` | Staff | `hasPermission("reports")`; `resolved` löscht Post/Kommentar (Zeile 114-129) | `id`; Body `status` ∈ `pending`/`resolved`/`rejected` (inline, Zeile 105) | – | `server/routes/reports.ts:100` |

#### 1.2.7 Admin-Monitoring (`/api/admin/monitoring`, `server/routes/monitoring.ts`)

Router-weit: `staffOnly` + Admin-IP-Allowlist (Mount) und `hasPermission("logs")` (`server/routes/monitoring.ts:14`).

| # | Methode | Pfad | Auth | Rolle/Recht (Ort) | Eingaben (Validierung) | Limiter | Datei:Zeile |
|---|---|---|---|---|---|---|---|
| 44 | GET | `/api/admin/monitoring/activity-logs` | Staff | `logs` (router.use) | Query `page` 1–100 000, `limit` 1–200 (`queryInt`), `category` ≤100, `severity` ≤50, `status` ≤50, `action` ≤100, `search` ≤200 (`queryString`), `userId` (`parseId`); Antwort über `toAdminLogRow` (maskierte IP) | – | `server/routes/monitoring.ts:17` |
| 45 | GET | `/api/admin/monitoring/anomalies` | Staff | `logs` | Query `status` ≤50; Beschreibung/Evidenz durch `redactText`/`redactJsonText` | – | `server/routes/monitoring.ts:81` |
| 46 | GET | `/api/admin/monitoring/metrics/overview` | Staff | `logs` | keine | – | `server/routes/monitoring.ts:117` |
| 47 | GET | `/api/admin/monitoring/metrics/chart-data` | Staff | `logs` | keine | – | `server/routes/monitoring.ts:166` |

#### 1.2.8 Admin-Analytics (`/api/admin/analytics`, `server/routes/analytics.ts`; `hasPermission("analytics")` Zeile 12)

| # | Methode | Pfad | Auth | Rolle/Recht (Ort) | Eingaben (Validierung) | Limiter | Datei:Zeile |
|---|---|---|---|---|---|---|---|
| 48 | GET | `/api/admin/analytics/overview` | Staff | `analytics` | Query `days` (`^\d{1,4}$`, 1–365, Standard 30) | – | `server/routes/analytics.ts:14` |
| 49 | GET | `/api/admin/analytics/hot-communities` | Staff | `analytics` | keine | – | `server/routes/analytics.ts:32` |
| 50 | GET | `/api/admin/analytics/top-creators` | Staff | `analytics` | keine | – | `server/routes/analytics.ts:59` |
| 51 | POST | `/api/admin/analytics/compute` | Staff | `analytics` | Body `date` (String ≤40, `^\d{4}-\d{2}-\d{2}`, Jahr ≥2000, ≤ morgen; inline Zeile 87-95) | – | `server/routes/analytics.ts:85` |

#### 1.2.9 Moderator-Performance (`/api/admin/performance`, `server/routes/mod-performance.ts`; `validateIdParams(["id"])` Zeile 9)

| # | Methode | Pfad | Auth | Rolle/Recht (Ort) | Eingaben (Validierung) | Limiter | Datei:Zeile |
|---|---|---|---|---|---|---|---|
| 52 | GET | `/api/admin/performance/leaderboard` | Staff | `isAuthenticated` + `checkPerm` = `hasPermission("performance")` (Zeile 19) | Query `period` ∈ `today`/`7d`/`30d`, `sortBy` ∈ `score`/`reports`/`tickets`/`response_time` (`pick`, Zeile 14-16) | – | `server/routes/mod-performance.ts:22` |
| 53 | GET | `/api/admin/performance/team-overview` | Staff | wie oben | keine | – | `server/routes/mod-performance.ts:34` |
| 54 | GET | `/api/admin/performance/moderator/:id` | Staff | wie oben | `id`; Query `period` | – | `server/routes/mod-performance.ts:44` |
| 55 | POST | `/api/admin/performance/snapshot` | Staff | wie oben | Body `date` (`yyyy-MM-dd`, 2000…morgen; inline Zeile 59-67) | – | `server/routes/mod-performance.ts:57` |

#### 1.2.10 Admin-Gruppen (`/api/admin/groups`, `server/routes/admin-groups.ts`; `hasPermission("groups")` Zeile 20, `validateIdParams(["id"])` Zeile 21)

| # | Methode | Pfad | Auth | Rolle/Recht (Ort) | Eingaben (Validierung) | Limiter | Datei:Zeile |
|---|---|---|---|---|---|---|---|
| 56 | GET | `/api/admin/groups` | Staff | `groups` | keine | – | `server/routes/admin-groups.ts:48` |
| 57 | POST | `/api/admin/groups` | Staff | `groups`; `holdsAll` gegen Rechteausweitung (Zeile 65) | Body `insertAdminGroupSchema` (`shared/schema.ts:604-612`: `name` 1–50, `description` ≤500, `permissions` String ≤2000 oder Array ≤50, `color`); bekannte Rechte (`normalisePermissions`, Zeile 27-34) | – | `server/routes/admin-groups.ts:58` |
| 58 | PATCH | `/api/admin/groups/:id` | Staff | `groups`; `holdsAll` für alte + neue Rechte (Zeile 111-114) | `id`; Body `insertAdminGroupSchema.partial()`, `isPlainBody` | – | `server/routes/admin-groups.ts:91` |
| 59 | DELETE | `/api/admin/groups/:id` | Staff | `groups`; `holdsAll` (Zeile 145) | `id` | – | `server/routes/admin-groups.ts:140` |
| 60 | POST | `/api/admin/groups/assign` | Staff | `groups`; `checkGroupAssignment` (Zeile 176-195: nicht eigene Gruppe, nicht Owner, keine Ausweitung) | Body `assignSchema` (Zeile 170: `userId` `dbId`, `groupId` `dbId`/null) | – | `server/routes/admin-groups.ts:198` |

#### 1.2.11 Admin (`/api/admin`, `server/routes/admin.ts`; `isAdmin` Zeile 28, `validateIdParams(["id"])` Zeile 30)

„AdminLim“ = Admin-Limiter 200/15 min/IP (`server/routes/admin.ts:467-473`, gilt für alle danach registrierten Routen).

| # | Methode | Pfad | Auth | Rolle/Recht (Ort) | Eingaben (Validierung) | Limiter | Datei:Zeile |
|---|---|---|---|---|---|---|---|
| 61 | GET | `/api/admin/stats` | Staff | `hasPermission("dashboard")` | keine | – | `server/routes/admin.ts:40` |
| 62 | GET | `/api/admin/users` | Staff | `hasPermission("users")` | Query `limit`/`offset` (Standard/Max 500), `role` ∈ `staff`/`admin`/`owner`/`user`, `q` ≤100 (LIKE escaped); Header `X-Total-Count`; alle Spalten außer Passwort | – | `server/routes/admin.ts:86` |
| 63 | GET | `/api/admin/reports` | Staff | `hasPermission("reports")` | Query `limit`/`offset`, `status` Enum; IP maskiert (`maskIp`) | – | `server/routes/admin.ts:125` |
| 64 | PATCH | `/api/admin/users/:id` | Staff | `hasPermission("users")`; Owner-Konten nur durch Owner (Zeile 223-225); Rollen nur durch Owner, letzter Owner geschützt (Zeile 228-246); `adminGroupId` nur mit `groups` + `checkGroupAssignment` (Zeile 250-258) | `id`; Body `adminUpdateUserSchema` (`shared/schema.ts:635-667`: u. a. `username`, `email`, Profilfelder, `karma`, `role`, `isAdmin`, `verified`, `emailVerified`, `isPrivate`, `isFrozen`, `isShadowBanned`, `frozenUntil`, `freezeReason`, `adminGroupId`) | – | `server/routes/admin.ts:201` |
| 65 | DELETE | `/api/admin/users/:id` | Staff | `hasPermission("users")`; nicht Owner, nicht sich selbst (Zeile 312-317) | `id` | – | `server/routes/admin.ts:304` |
| 66 | POST | `/api/admin/reset-roles` | Owner | `isOwner` (zusätzlich zu `isAdmin`) | keine; setzt alle Nicht-Owner auf `user` | – | `server/routes/admin.ts:370` |
| 67 | PATCH | `/api/admin/reports/:id` | Staff | `hasPermission("reports")` | `id`; Body `adminUpdateReportSchema` (`shared/schema.ts:669`) | – | `server/routes/admin.ts:380` |
| 68 | GET | `/api/admin/logs` | Staff | `hasPermission("logs")` | Query `category` ≤100, `severity` ≤50, `status` ≤50, `search` ≤200, `adminId` (`parseId`); max. 100 Zeilen, `toAdminLogRow` | – | `server/routes/admin.ts:428` |
| 69 | GET | `/api/admin/logs/export` | Staff | `hasPermission("logs")` | Query `limit`/`offset` (Standard/Max 5000; `offset` ≤10 000 000), `format` ∈ `csv`/sonst JSON; CSV mit Formel-Neutralisierung (`csvField`, Zeile 476-480) | AdminLim | `server/routes/admin.ts:482` |
| 70 | GET | `/api/admin/settings` | Staff | `hasPermission("settings")` | keine; `isSensitive`-Werte als `********` | AdminLim | `server/routes/admin.ts:514` |
| 71 | PATCH | `/api/admin/settings/:id` | Staff | `hasPermission("settings")`; `isReadonly` → 403 | `id`; Body `value`: **unvalidiert** (beliebiger JSON-Wert, an `SettingsService.set`) | AdminLim | `server/routes/admin.ts:529` |
| 72 | POST | `/api/admin/settings/clear-cache` | Staff | `hasPermission("settings")` | keine | AdminLim | `server/routes/admin.ts:546` |
| 73 | POST | `/api/admin/settings/seed` | Staff | `hasPermission("settings")` | keine | AdminLim | `server/routes/admin.ts:556` |
| 74 | POST | `/api/admin/bulk/users` | Staff | `hasPermission("users")`; Owner/sich selbst übersprungen (`server/services/bulk-action-service.ts:70-71`) | Body `bulkUsersSchema` (Zeile 568-574: `user_ids` 1–100, `action` ∈ `ban`/`account`/`shadow`/`unban`, `reason`, `duration_hours` 1–87 600) | AdminLim | `server/routes/admin.ts:588` |
| 75 | POST | `/api/admin/bulk/reports` | Staff | `hasPermission("reports")` | Body `bulkReportsSchema` (Zeile 575-579) | AdminLim | `server/routes/admin.ts:608` |
| 76 | POST | `/api/admin/bulk/posts` | Staff | `hasPermission("reports")`; Owner-Posts nur durch Owner (`server/services/bulk-action-service.ts:187`) | Body `bulkPostsSchema` (Zeile 580-584) | AdminLim | `server/routes/admin.ts:624` |
| 77 | GET | `/api/admin/bans` | Staff | `hasPermission("security")` | Query `limit`/`offset`, `active` (`1`/`true`); volle IPs/Geräte-IDs | AdminLim | `server/routes/admin.ts:642` |
| 78 | POST | `/api/admin/bans` | Staff | `hasPermission("security")`; nicht sich selbst, nicht Owner (`createBan`, Zeile 690-695) | Body `createBanSchema` (Zeile 656-673: `ban_type` ∈ `account`/`shadow`/`ip`/`hardware`, `user_id`, `ip_address` (`net.isIP`), `device_fingerprint` ≤128, `reason`, `severity`, `duration_hours` 0–87 600) | AdminLim | `server/routes/admin.ts:675` |
| 79 | PATCH | `/api/admin/bans/:id/revoke` | Staff | `hasPermission("security")` | `id`; Body `revokeSchema` (Zeile 734) | AdminLim | `server/routes/admin.ts:736` |
| 80 | POST | `/api/admin/users/:id/ban` | Staff | `hasPermission("users")`; `createBan`-Regeln | `id`; Body `userBanSchema` (Zeile 761-765) | AdminLim | `server/routes/admin.ts:767` |
| 81 | POST | `/api/admin/users/:id/unban` | Staff | `hasPermission("users")` | `id`; Body `revokeSchema` | AdminLim | `server/routes/admin.ts:778` |
| 82 | GET | `/api/admin/auto-punishments` | Staff | `hasPermission("auto_punishment")` | keine | AdminLim | `server/routes/admin.ts:811` |
| 83 | POST | `/api/admin/auto-punishments/rules` | Staff | `hasPermission("auto_punishment")` | Body `insertAutoPunishmentRuleSchema` (`shared/schema.ts:614-626`) | AdminLim | `server/routes/admin.ts:828` |
| 84 | PATCH | `/api/admin/auto-punishments/rules/:id` | Staff | `hasPermission("auto_punishment")` | `id`; Body `insertAutoPunishmentRuleSchema.partial()`, `isPlainBody` | AdminLim | `server/routes/admin.ts:844` |
| 85 | DELETE | `/api/admin/auto-punishments/rules/:id` | Staff | `hasPermission("auto_punishment")` | `id` | AdminLim | `server/routes/admin.ts:865` |

#### 1.2.12 Stress-Tests (`/api/security`, `server/routes/security.ts`)

| # | Methode | Pfad | Auth | Rolle/Recht (Ort) | Eingaben (Validierung) | Limiter | Datei:Zeile |
|---|---|---|---|---|---|---|---|
| 86 | POST | `/api/security/stress-test` und `/api/security/stress-test/:testName` (optionaler Parameter) | Staff | `staffOnly` (Mount) + `hasPermission('stress_test')`; **keine** Admin-IP-Allowlist | `testName` ∈ `getAvailableTests()` oder `all`; Body `stressSchema` (Zeile 14-17: `intensity` ∈ `low`/`medium`/`high`/`extreme`, `duration` 1–300 s); Antwort als Server-Sent Events | Ein-Lauf-Sperre | `server/routes/security.ts:20` |
| 87 | GET | `/api/security/stress-test/available` | Staff | wie oben | keine | – | `server/routes/security.ts:66` |

#### 1.2.13 Tickets (`/api/tickets`, `server/routes/tickets.ts`; `validateIdParams(["id","cId"])` Zeile 15)

„Ticket-Staff“ = Owner oder Admin mit Recht `tickets` (`isTicketStaff`, Zeile 63, `userHasPermission`).
`loadTicket` (Zeile 65-68 → `server/services/ticket-service.ts:161-175`): Nicht-Ticket-Staff sieht nur eigene Tickets;
interne Kommentare nur für Owner.

| # | Methode | Pfad | Auth | Rolle/Recht (Ort) | Eingaben (Validierung) | Limiter | Datei:Zeile |
|---|---|---|---|---|---|---|---|
| 88 | GET | `/api/tickets/stats` | Staff | `hasPermission("tickets")` | keine | – | `server/routes/tickets.ts:71` |
| 89 | GET | `/api/tickets` | angemeldet | Nicht-Ticket-Staff nur eigene (`server/services/ticket-service.ts:96`) | Query `status`, `priority`, `type`, `sortBy` (Whitelist), `search` ≤200, `assignedTo`/`createdBy` (`parseId`), `page` 1–100 000, `limit` 1–100 (inline Zeile 85-100) | – | `server/routes/tickets.ts:81` |
| 90 | GET | `/api/tickets/:id` | angemeldet | `loadTicket` | `id` | – | `server/routes/tickets.ts:111` |
| 91 | POST | `/api/tickets` | angemeldet | – | Body `createTicketSchema` (Zeile 22-31: `title` 10–200, `description` 50–10 000, `type`, `priority`, `relatedUrl` nur http(s), `relatedUserId`, `relatedPostId`) | – | `server/routes/tickets.ts:122` |
| 92 | PATCH | `/api/tickets/:id` | angemeldet | `loadTicket`; Owner: `ownerUpdateSchema` (Zeile 33-39); alle anderen nur `status: "closed"` (`creatorUpdateSchema`, Zeile 40-43; inline Zeile 172) | `id`; Body s. o., `isPlainBody` | – | `server/routes/tickets.ts:150` |
| 93 | DELETE | `/api/tickets/:id` | Owner | `checkOwner` = `isOwner` (Zeile 60) | `id` | – | `server/routes/tickets.ts:200` |
| 94 | POST | `/api/tickets/:id/comments` | angemeldet | `loadTicket`; `isInternal` nur Owner (Zeile 227-229) | `id`; Body `commentSchema` (Zeile 44-47: `content` 1–5000, `isInternal`) | – | `server/routes/tickets.ts:214` |
| 95 | PATCH | `/api/tickets/:id/comments/:cId` | angemeldet | `authorizeComment` (Zeile 253-261 → `checkCommentAccess`, `server/services/ticket-service.ts:311-318`: Autor oder Ticket-Staff) | `id`, `cId`; Body `editCommentSchema` (Zeile 48) | – | `server/routes/tickets.ts:264` |
| 96 | DELETE | `/api/tickets/:id/comments/:cId` | angemeldet | `authorizeComment` | `id`, `cId` | – | `server/routes/tickets.ts:282` |
| 97 | POST | `/api/tickets/:id/restore` | Owner | `isOwner` | `id` | – | `server/routes/tickets.ts:298` |
| 98 | GET | `/api/tickets/:id/history` | angemeldet | `loadTicket` | `id` | – | `server/routes/tickets.ts:312` |

#### 1.2.14 Direktnachrichten (`/api/messages`, `server/routes/messages.ts`; `validateIdParams(["userId"])` Zeile 13)

| # | Methode | Pfad | Auth | Rolle/Recht (Ort) | Eingaben (Validierung) | Limiter | Datei:Zeile |
|---|---|---|---|---|---|---|---|
| 99 | POST | `/api/messages` | angemeldet | gegenseitiges Folgen inline (Zeile 29-34); Shadow-Ban → Nachricht `withheld` (Zeile 38-42) | Body `messageSchema` (`shared/validation.ts:99-102`: `receiverId`, `content` 1–5000) | – | `server/routes/messages.ts:18` |
| 100 | GET | `/api/messages/unread/count` | angemeldet | eigene Daten | keine | – | `server/routes/messages.ts:66` |
| 101 | GET | `/api/messages/:userId` | angemeldet | nur Konversation des Aufrufers; markiert als gelesen | `userId`; Query `before` (`parseId`); max. 100 | – | `server/routes/messages.ts:80` |

#### 1.2.15 Benachrichtigungen (`/api/notifications`, `server/routes/notifications.ts`; `validateIdParams(["id"])` Zeile 13)

| # | Methode | Pfad | Auth | Rolle/Recht (Ort) | Eingaben (Validierung) | Limiter | Datei:Zeile |
|---|---|---|---|---|---|---|---|
| 102 | GET | `/api/notifications` | angemeldet | eigene; `forRecipient` filtert Shadow-Akteure (Zeile 28-37) | Query `limit`, `offset`, `unreadOnly`, `type` (Komma-Liste, ≤20 Einträge à ≤50) – nur String-Werte (Zeile 19) | – | `server/routes/notifications.ts:42` |
| 103 | GET | `/api/notifications/counts` | angemeldet | eigene | keine | – | `server/routes/notifications.ts:72` |
| 104 | POST | `/api/notifications/seen` | angemeldet | eigene | keine | – | `server/routes/notifications.ts:86` |
| 105 | POST | `/api/notifications/read-all` | angemeldet | eigene | keine | – | `server/routes/notifications.ts:100` |
| 106 | POST | `/api/notifications/:id/read` | angemeldet | nur eigene (`markNotificationAsReadForUser`) | `id` | – | `server/routes/notifications.ts:114` |
| 107 | DELETE | `/api/notifications` | angemeldet | eigene | keine | – | `server/routes/notifications.ts:130` |
| 108 | DELETE | `/api/notifications/:id` | angemeldet | nur eigene (`archiveNotificationForUser`) | `id` | – | `server/routes/notifications.ts:143` |
| 109 | GET | `/api/notifications/preferences` | angemeldet | eigene | keine | – | `server/routes/notifications.ts:159` |
| 110 | PATCH | `/api/notifications/preferences` | angemeldet | eigene | Body `preferencesSchema` (Zeile 172-178: Flags aus `PREFERENCE_FLAGS`, 0/1/bool) | – | `server/routes/notifications.ts:183` |

#### 1.2.16 Themes (`/api/user/themes`, `server/routes/themes.ts`; `validateIdParams(["id"])` Zeile 14)

| # | Methode | Pfad | Auth | Rolle/Recht (Ort) | Eingaben (Validierung) | Limiter | Datei:Zeile |
|---|---|---|---|---|---|---|---|
| 111 | GET | `/api/user/themes` | angemeldet | eigene | keine | – | `server/routes/themes.ts:23` |
| 112 | POST | `/api/user/themes` | angemeldet | eigene; gleicher Name → Update (Upsert, Zeile 41-47) | Body `insertThemeSchema` (`shared/validation.ts:51-62`: `name` 1–60, `colors` JSON-Objekt-Text 1–20 000) | – | `server/routes/themes.ts:33` |
| 113 | PATCH | `/api/user/themes/:id` | angemeldet | Theme muss in eigener Liste sein (Zeile 60-65) | `id`; Body `insertThemeSchema.partial()`, `isPlainBody` | – | `server/routes/themes.ts:57` |
| 114 | DELETE | `/api/user/themes/:id` | angemeldet | eigenes Theme; `Default Blue` nicht löschbar | `id` | – | `server/routes/themes.ts:87` |
| 115 | POST | `/api/user/themes/background` | angemeldet | – | Multipart-Feld `background` (siehe Abschnitt 2) | – | `server/routes/themes.ts:111` |
| 116 | DELETE | `/api/user/themes/background/:fileRef` | angemeldet | Datei-Owner aus Dateiname (`OWNED_BG`, Zeile 21, 162-168); Pfad im Upload-Ordner; nicht mehr referenziert | `fileRef` (Regex `OWNED_BG`) | – | `server/routes/themes.ts:155` |

#### 1.2.17 Benutzer-Router (`server/routes/users.ts`, gemountet unter `/api/users`, `/api/user` und `/api`)

`validateIdParams(["userId"])` Zeile 27; `username`-Prüfung (≤100, keine Steuerzeichen) Zeile 29-35. Routen mit
`usersMountOnly` (Zeile 23-24) antworten nur unter `/api/users`. `GET /communities` dieses Routers ist unter dem
`/api`-Mount durch `GET /api/communities` des Community-Routers verdeckt (nicht erreichbar).

| # | Methode | Pfad | Auth | Rolle/Recht (Ort) | Eingaben (Validierung) | Limiter | Datei:Zeile |
|---|---|---|---|---|---|---|---|
| 117 | POST | `/api/follow/:userId` | angemeldet | `isAuthenticated`; nicht sich selbst | `userId` | – | `server/routes/users.ts:54` |
| 118 | POST | `/api/user/follow/:userId` | angemeldet | wie #117 | `userId` | – | `server/routes/users.ts:54` |
| 119 | POST | `/api/users/follow/:userId` | angemeldet | wie #117 | `userId` | – | `server/routes/users.ts:54` |
| 120 | DELETE | `/api/follow/:userId` | angemeldet | `isAuthenticated` | `userId` | – | `server/routes/users.ts:101` |
| 121 | DELETE | `/api/user/follow/:userId` | angemeldet | wie #120 | `userId` | – | `server/routes/users.ts:101` |
| 122 | DELETE | `/api/users/follow/:userId` | angemeldet | wie #120 | `userId` | – | `server/routes/users.ts:101` |
| 123 | GET | `/api/followers` | angemeldet | eigene Liste | keine | – | `server/routes/users.ts:134` |
| 124 | GET | `/api/user/followers` | angemeldet | eigene Liste | keine | – | `server/routes/users.ts:134` |
| 125 | GET | `/api/users/followers` | angemeldet | eigene Liste | keine | – | `server/routes/users.ts:134` |
| 126 | GET | `/api/following` | angemeldet | eigene Liste | keine | – | `server/routes/users.ts:145` |
| 127 | GET | `/api/user/following` | angemeldet | eigene Liste | keine | – | `server/routes/users.ts:145` |
| 128 | GET | `/api/users/following` | angemeldet | eigene Liste | keine | – | `server/routes/users.ts:145` |
| 129 | GET | `/api/user/communities` | angemeldet | eigene Mitgliedschaften | keine | – | `server/routes/users.ts:307` |
| 130 | GET | `/api/users/communities` | angemeldet | eigene Mitgliedschaften | keine | – | `server/routes/users.ts:307` |
| 131 | GET | `/api/moderated-communities` | angemeldet | eigene | keine | – | `server/routes/users.ts:317` |
| 132 | GET | `/api/user/moderated-communities` | angemeldet | eigene | keine | – | `server/routes/users.ts:317` |
| 133 | GET | `/api/users/moderated-communities` | angemeldet | eigene | keine | – | `server/routes/users.ts:317` |
| 134 | GET | `/api/search` | angemeldet | – | Query `q` (nur String; Storage: Steuerzeichen entfernt, ≤50, LIKE escaped, max. 10 Treffer, `server/storage/user-storage.ts:552-575`); Antwort `toPublicUser` | – | `server/routes/users.ts:328` |
| 135 | GET | `/api/user/search` | angemeldet | wie #134 | wie #134 | – | `server/routes/users.ts:328` |
| 136 | GET | `/api/users/search` | angemeldet | wie #134 | wie #134 | – | `server/routes/users.ts:328` |
| 137 | POST | `/api/profile-upload` | angemeldet | – | Multipart-Feld `image`, Feld `type` ∈ `avatar`/`cover` (inline Zeile 412-416); siehe Abschnitt 2 | – | `server/routes/users.ts:405` |
| 138 | POST | `/api/user/profile-upload` | angemeldet | wie #137 | wie #137 | – | `server/routes/users.ts:405` |
| 139 | POST | `/api/users/profile-upload` | angemeldet | wie #137 | wie #137 | – | `server/routes/users.ts:405` |
| 140 | GET | `/api/users/:username` | anonym | Inhalte privater Profile nur für Eingeloggte (`canSeeContentOf`, Zeile 48); E-Mail nur für sich selbst (`toSelfUser`) | `username` | – | `server/routes/users.ts:340` |
| 141 | GET | `/api/users/:username/posts` | anonym | `canSeeContentOf` → 403 `PRIVATE_PROFILE`; Shadow-Ban/private Communities gefiltert | `username` | – | `server/routes/users.ts:162` |
| 142 | GET | `/api/users/:username/comments` | anonym | wie #141 | `username` | – | `server/routes/users.ts:208` |
| 143 | GET | `/api/users/:username/liked` | anonym | wie #141 | `username` | – | `server/routes/users.ts:271` |
| 144 | GET | `/api/users/:username/saved` | angemeldet | `usersMountOnly` + `isAuthenticated`; nur eigener Benutzername (Zeile 296-298) | `username` | – | `server/routes/users.ts:290` |

### 1.3 Routen und Handler außerhalb der Routen-Inventur

| # | Methode | Pfad | Auth | Prüfung | Eingaben | Datei:Zeile |
|---|---|---|---|---|---|---|
| A1 | GET (Upgrade) | `/ws` | angemeldet | Origin-Prüfung, Session, Passwort-Stempel, Account-Ban (siehe Abschnitt 3) | Cookie | `server/routes/index.ts:327-377` |
| A2 | GET/HEAD | `/uploads/*` | anonym | keine (vor Session/Ban-Check/Rate-Limit) | Pfad (`express.static`, `dotfiles: 'ignore'`, `fallthrough: false`) | `server/index.ts:89-109` |
| A3 | OPTIONS | `*` | anonym | CORS-Preflight durch `cors()` (Antwort ohne weitere Middleware) | `Origin`, `Access-Control-Request-*` | `server/index.ts:70-73` |
| A4 | alle | `/api/*` (unbekannt) | anonym | – | – → 404 `{"error":"Not found"}` | `server/routes/index.ts:320` |
| A5 | GET/HEAD | statische Client-Dateien (`dist/public`, z. B. `/assets/*`, `/locales/*`) | anonym; Staff-Dateien nur Staff | `staffAssetGuard` + Gegenprüfung in `serveStatic`; Cache-Header je Pfad | Pfad | `server/vite.ts:100-136`, `server/staff-assets.ts:60-67` |
| A6 | alle | `*` (SPA-Fallback, Produktion) | anonym | `/api…` → 404 JSON; Dateipfade (`isFileRequest`) → 404 `text/plain`; sonst `index.html` mit `no-store` | Pfad | `server/vite.ts:139-153`, `server/vite.ts:18-29` |
| A7 | alle | Vite-Middleware (nur `NODE_ENV=development`: `/@vite/*`, `/src/*`, `/@fs/*`, HMR-Upgrades) | anonym | Vite `allowedHosts: true`; `/src/staff/*` durch `staffAssetGuard` | – | `server/vite.ts:44-71` |
| A8 | alle | `*` (SPA-Fallback, Entwicklung) | anonym | wie A6, `index.html` über `vite.transformIndexHtml` | Pfad | `server/vite.ts:72-97` |
| A9 | HEAD | alle GET-Routen aus 1.2 | wie GET | Express beantwortet HEAD automatisch über die GET-Handler | – | (Express-Verhalten) |

### 1.4 Abgleich mit `npx tsx tests/security/routes.ts`

- Das Werkzeug gibt **144** Routen aus (nicht 146). Alle 144 sind oben als #1–#144 enthalten und am Handler geprüft.
- Das Werkzeug zeigt nur Middleware aus der Routen-Signatur. Router-weite Prüfungen fehlen in seiner Ausgabe:
  `hasPermission("groups")` (`server/routes/admin-groups.ts:20`), `hasPermission("logs")` (`server/routes/monitoring.ts:14`),
  `hasPermission("analytics")` (`server/routes/analytics.ts:12`), `isAdmin` (`server/routes/admin.ts:28`), `aiLimiter`
  (`server/routes/ai.ts:28`), Mount-Middleware `staffOnly` und Admin-IP-Allowlist (`server/routes/index.ts:235,238`) sowie
  Inline-Prüfungen (`/api/feed/communities`, `/api/user`, `/api/profile`, `/api/profile/password`).
- `POST /api/security/stress-test/:testName?` steht für zwei erreichbare Pfade (mit und ohne Parameter).
- Nicht erfasst werden die Einträge A1–A9 aus 1.3.

---

## 2. Uploads

| Route | Multer-Konfiguration | Akzeptierte Typen | Größen-/Anzahl-Limits | Validierung | Gespeicherter Name | Datei:Zeile |
|---|---|---|---|---|---|---|
| `POST /api/posts` (#13) | `postUpload.any()` über `receivePostMedia`; Fehler → 400 `INVALID_TYPE`/`INVALID_UPLOAD`, 413 `FILE_TOO_LARGE`; abgelehnte Posts löschen ihre Dateien (`removeUploadedFiles`) | `image/jpeg`, `image/png`, `image/gif`, `video/mp4`, `video/webm` (`POST_MEDIA_TYPES`) nach **vom Client angegebenem** MIME-Typ; andere → `UploadTypeError` | `fileSize` 50 MB, `files` 1, `fields` 20, `fieldSize` 256 KB; Bilder zusätzlich ≤ 10 MB nach dem Upload (`IMAGE_LIMIT`) | `checkFileSignature` (Magic Bytes: JPEG `ffd8ff`, PNG, GIF `47494638`, WebM `1a45dfa3`, MP4 `ftyp` an Offset 4); Bilder: `sanitizeImage` (sharp-Metadaten, max. 50 MP pro Frame, 1,5 GP für Animationen, Neukodierung im eigenen Format, EXIF entfernt); Videos nur Signatur | `<Date.now()>-<Math.random()*1e9>.<ext>`, Endung aus MIME (`.jpg/.png/.gif/.mp4/.webm`); in DB `posts.media_url` = Dateiname, `media_type` = `image`/`video` | `server/routes/posts.ts:73-87,159-182`, `server/utils/file-upload.ts:8-52,75-118,126-172` |
| `POST /api/user/themes/background` (#115) | `themeBackgroundUpload.single("background")`; Multer-Fehler → `globalErrorHandler` | `image/jpeg`, `image/png`, `image/gif`, `image/webp`; andere werden **still verworfen** (`cb(null,false)`) → 400 „No file uploaded“ | `fileSize` 5 MB; kein `files`/`fields`-Limit gesetzt | `checkFileSignature` (WebP: `RIFF`…`WEBP`), `sanitizeImage`; Dateiname nach Umbenennung gegen `OWNED_BG` geprüft | erst `theme-bg-<ts>-<rand>.<ext>`, dann `theme-bg-u<userId>-<ts>-<rand>.<ext>`; Antwort `{ fileRef, url: "/uploads/<name>" }` | `server/routes/themes.ts:111-153`, `server/utils/file-upload.ts:175-205` |
| `POST /api/{users,user,}/profile-upload` (#137–#139) | `profileUpload.single("image")` über `receiveProfileImage`; Fehler → 413/400 | `image/jpeg`, `image/png`, `image/webp`; andere still verworfen → 400 `NO_FILE` | `fileSize` 10 MB, `files` 1 | Feld `type` ∈ `avatar`/`cover`; `checkFileSignature`; `processProfileImage`: sharp `limitInputPixels` 50 MP, `rotate()`, Resize (Avatar 512×512 `cover`, Cover ≤1800×1800 `inside`), WebP q82; Original gelöscht | `profile-<ts>-<rand>.webp`; Antwort `{ url: "/uploads/<name>" }`; Profil wird erst per `PATCH /api/profile` geändert | `server/routes/users.ts:389-456`, `server/utils/file-upload.ts:206-270` |
| `DELETE /api/user/themes/background/:fileRef` (#116) | – | – | – | `OWNED_BG`, Benutzer-ID im Namen = Aufrufer, `path.dirname` = Upload-Ordner, nicht in eigenem Theme referenziert | – | `server/routes/themes.ts:155-198` |

Weitere Stellen, an denen Upload-Pfade als Eingabe angenommen werden:

- `PATCH /api/profile`: `avatarUrl`, `coverUrl`, `profilePictureUrl` = beliebige Datei `^/uploads/[\w.-]+$` (`server/auth.ts:630-637`).
- `POST /api/communities`: `imageUrl` = `/uploads/…` oder externe http(s)-URL (`shared/validation.ts:40-44`).
- `PATCH /api/admin/users/:id`: `avatarUrl`, `profilePictureUrl`, `coverUrl` = Freitext ≤2048 (`shared/schema.ts:642-644`).

Speicherort und Auslieferung:

- Verzeichnis `path.join(process.cwd(), "uploads")`, beim Start angelegt (`server/index.ts:80-86`, `server/utils/file-upload.ts:121-124`,
  `server/routes/themes.ts:16`); Docker-Volume `uploads_data:/app/uploads` (`docker-compose.yml:104-106`), Verzeichnis im
  Image `chown appuser` (`Dockerfile:51-52`).
- Auslieferung unter `/uploads` (`server/index.ts:89-109`) durch `express.static(uploadsDir, { index: false, redirect: false, dotfiles: 'ignore', fallthrough: false })`;
  `Content-Type` aus der Dateiendung (send/mime). Gesetzte Header:
  - `Content-Security-Policy: default-src 'none'; img-src 'self' data: blob:; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox`
  - `X-Content-Type-Options: nosniff`
  - `Cache-Control: public, max-age=31536000, immutable`
  - `X-Accel-Buffering: no`
  - zusätzlich die helmet-Header aus Schritt 3 (CSP überschrieben) und CORS (Schritt 4).
- Keine Authentifizierung, kein Ban-Check, kein `apiLimiter`, kein Access-Log; nicht gefundene Dateien → Fehler 404 über
  `globalErrorHandler` (JSON `BAD_REQUEST`). Vor `express.static` läuft pro Request `fs.existsSync(path.join(uploadsDir, req.path))`
  nur für ein Debug-Log (`server/index.ts:92-94`).
- Kein Code löscht Mediendateien beim Löschen von Posts oder Konten (kein `unlink` in `server/storage/*`, `server/routes/admin.ts:320-350`).

---

## 3. WebSocket

| Aspekt | Verhalten | Datei:Zeile |
|---|---|---|
| Server | `new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })`, Upgrade über `httpServer.on('upgrade')` | `server/routes/index.ts:324-327` |
| Pfad | nur `/ws` (URL mit Basis `http://localhost` geparst); andere Pfade → `404 Not Found` und Socket zerstört, außer `NODE_ENV=development` (Vite-HMR übernimmt) | `server/routes/index.ts:336-347` |
| Origin-Prüfung | `Origin` vorhanden und nicht `isAllowedOrigin` → `403 Forbidden`; **fehlender** `Origin`-Header wird akzeptiert | `server/routes/index.ts:352-356`, `server/utils/origins.ts:16-27` |
| Authentifizierung beim Upgrade | `sessionParser` direkt auf dem Upgrade-Request; `session.passport.user` nötig; Benutzer muss existieren, `authStamp === passwordStamp(user.password)`, kein aktiver Account-Ban (`isAccountBanned`); sonst `401 Unauthorized`; Fehler → `500` | `server/routes/index.ts:358-376` |
| Nicht geprüft beim Upgrade | `apiLimiter`, CSRF, `banCheckMiddleware` (IP-/Geräte-Bans, Freeze), Wartungsmodus, Idle-Timeout, Admin-IP-Allowlist | (nicht vorhanden in `server/routes/index.ts:327-377`) |
| Verbindungsregistrierung | `addConnection(userId, ws, req.sessionID)`: `Map<userId, UserSockets>`, ein Eintrag pro Tab, kein Limit je Benutzer; `close` → `removeConnection` | `server/routes/index.ts:379-402`, `server/services/websocket.ts:8-71` |
| Client → Server | kein `message`-Handler; eingehende Frames werden nur vom `ws`-Parser verarbeitet (max. 64 KiB); Protokollfehler → `ws.terminate()` | `server/routes/index.ts:383-388` |
| Heartbeat/Ping | keiner | – |
| Schließen durch Server | Logout: Sockets derselben Session, Code 4001 „Logged out“ (`server/auth.ts:567`, `server/services/websocket.ts:74-78`); Passwortänderung: alle Sockets des Benutzers, Code 4001 „Password changed“ (`server/auth.ts:684`, `server/services/websocket.ts:81-86`); fehlende Session im `connection`-Handler: Code 1008 (`server/routes/index.ts:390-394`) | s. Spalte |

Nachrichten Server → Client (alle JSON-Text):

| Typ | Inhalt | Empfänger | Auslöser | Datei:Zeile |
|---|---|---|---|---|
| `new_post` | `{ type, postId }` | öffentlicher Post ohne Shadow-Autor: **alle** verbundenen Benutzer (`broadcastMessage`); private Community: Mitglieder + Staff; Shadow-gebannter Autor: Autor, Staff, andere Shadow-Gebannte | `POST /api/posts` | `server/routes/posts.ts:208`, `server/utils/community-access.ts:131-153`, `server/services/websocket.ts:88-90` |
| `new_comment` | `{ type, postId, commentId }` | wie `new_post` (Akteur = Kommentarautor) | `POST /api/comments` | `server/routes/comments.ts:62`, `server/utils/community-access.ts:131-153` |
| `new_report` | `{ type, data: { id } }` | verbundene Benutzer mit Rolle `admin`/`owner` und Recht `reports` | `POST /api/reports` | `server/routes/reports.ts:71-78` |
| `notification` | `{ type, data: <notifications-Zeile> + actor{ id, username, profilePictureUrl } }` (enthält u. a. `title`, `message`, `preview` mit bis zu 100 Zeichen Nachrichten-/Kommentartext, `actionUrl`) | der Empfänger (`sendToUser`), falls Präferenz es erlaubt und Akteur nicht Shadow-gebannt | alle `notificationService.notify`-Aufrufe (Follow, Like, Kommentar, Mention, DM, Community-Anfragen, Report-Ergebnis, Ticket-Antwort, Auto-Punishment-Warnung) | `server/services/notification-service.ts:43-78,133-150` |

---

## 4. Externe Requests

| Ziel | Aufrufstelle | Auslöser | Benutzereingaben, die ankommen | Konfiguration | Datei:Zeile |
|---|---|---|---|---|---|
| SendGrid (`@sendgrid/mail`, API-Host der Bibliothek) | `sgMail.send(msg)` | `POST /api/register`, nur wenn `SENDGRID_API_KEY` mit `SG.` beginnt | `to` = registrierte E-Mail; `username` (HTML-escaped) im HTML-Body; Verifikations-Token im Link `${REPLIT_DOMAIN}/verify-email?token=…`; Absender fest `noreply@purecoffee.com` | `SENDGRID_API_KEY`, `REPLIT_DOMAIN` | `server/auth.ts:471-482`, `server/utils/email.ts:4-39` |
| Groq (`groq-sdk`, Modell `llama-3.3-70b-versatile`) | `groq.chat.completions.create` | `POST /api/ai/generate`, nur mit `GROQ_API_KEY` (sonst Mock-Antwort nach 1,5 s) | `topic` (≤500) im User-Prompt; `language` (Regex) im System-Prompt; `imageContext` wird nicht gesendet (nur „Bild vorhanden“-Hinweis); Antworttext geht unverändert an den Client | `GROQ_API_KEY`; `temperature` 0.7, `max_tokens` 300 | `server/services/openai.ts:6-73`, `server/routes/ai.ts:44-50` |
| PostgreSQL / Neon | `pg.Pool` bzw. `@neondatabase/serverless` `Pool` (WebSocket über `ws`, wenn `DATABASE_URL` `neon.tech` enthält) | jede DB-Abfrage | parametrisierte Queries | `DATABASE_URL`, `DB_*` | `server/db.ts:97-112,796-812,819-826` |
| Eigener Server über Loopback (`http://localhost:5000`, `ws://localhost:5000/ws`, fest kodiert) | `axios` / `ws` in den Stress-Tests | `POST /api/security/stress-test` | nur `intensity`/`duration` (Anzahl/Dauer); Ziele: `GET /api/posts`, `/api/communities`, `/api/public/settings`, `/api/feed/communities`; `POST /api/register` + `/api/login` (ohne CSRF-Token); `POST /api/upload` (existiert nicht); WebSocket-Flut | – | `server/services/stress-tests/api-endpoint-stress.ts:9-14,38-43`, `server/services/stress-tests/authentication-stress.ts:33-41`, `server/services/stress-tests/concurrent-user-test.ts:27-56`, `server/services/stress-tests/file-upload-stress.ts:37`, `server/services/stress-tests/websocket-stress.ts:35,62-70` |
| Docker-Healthcheck | `wget -qO- http://localhost:5000/api/health` | alle 30 s im Container | – | – | `Dockerfile:64-65` |
| Google Fonts (vom **Browser**) | `<link href="https://fonts.googleapis.com/css2?family=…">` | Theme mit nicht selbst gehosteter Schrift | Schriftname aus dem eigenen Theme (`safeFontName`) | CSP erlaubt `fonts.googleapis.com`/`fonts.gstatic.com` (`server/index.ts:53-54`) | `client/src/lib/theme-utils.ts:653-675` |
| Externe Bild-URLs (vom Browser) | Community-`imageUrl` darf eine externe http(s)-URL sein | Anzeige einer Community | gespeicherte URL | CSP `img-src 'self' data: blob:` | `shared/validation.ts:40-44`, `server/index.ts:48` |

Im Servercode gibt es außer diesen Stellen keine weiteren `fetch`/`axios`/`http(s).request`-Aufrufe (Suche über
`server`, `shared`, `scripts`).

---

## 5. Zeitgesteuerte Jobs

| Job | Intervall / Zeitpunkt | Wirkung | Start | Datei:Zeile |
|---|---|---|---|---|
| Analytics- und Mod-Performance-Snapshot | `setInterval` alle 60 s; läuft, wenn lokale Zeit genau 00:05 | `analyticsService.computeDailySnapshot(gestern)` und `moderatorPerformanceService.computeDailySnapshot(gestern)` → `analytics_snapshots`, `creator_analytics`, `community_analytics`, `moderator_performance_snapshots` | beim Start (kein `unref`) | `server/index.ts:226-239` |
| Start-Bootstrap (einmalig) | beim Start | Migrationen, Spalten-/Unique-Fixes, `bootstrapAccounts` (Legacy-Fixes, Initial-Owner), `SettingsService.seed`, Site-Name-Korrektur, Ticket-/ModPerf-Tabellen, `seedDefaultRules`, Analytics der letzten 7 Tage (falls leer), ModPerf der letzten 8 Tage | `server/index.ts:143-223` | `server/index.ts:143-223`, `server/db-migrations.ts:35-43` |
| Ban-Ablauf-Sweep | erstmals nach 10 s, dann alle 5 min (`unref`) | `expireBans()`: abgelaufene temporäre Bans `isActive = 0`, Shadow-Flag aufheben | beim Import von `server/routes/admin.ts` (`startBanExpirySweep()`, Zeile 32) | `server/services/bulk-action-service.ts:37-53` |
| Datenaufbewahrung (Retention) | erstmals 2 min nach Start, dann alle 24 h (`unref`); aus mit `DATA_RETENTION_DISABLED=true` | löscht in Batches `activity_logs` und `anomaly_events` (außer von Bans referenzierte) älter als `security.data_retention_days` (Standard 90, 0 = nie), abgelaufene Sessions (PostgreSQL), abgelaufene `verification_tokens` | `bootstrapAccounts()` (`server/db-migrations.ts:42`) | `server/db-maintenance/retention.ts:46-116` |
| Health-Snapshot (Metriken) | alle 5 min (kein `unref`) | zählt aktive Benutzer, Posts/h, Fehlerquote, Login-Fehler/h, offene Anomalien, offene Tickets → `system_metrics` | beim Import von `metrics-service.ts` | `server/services/metrics-service.ts:42-105` |
| Stündliche Aggregation | alle 60 min | `aggregateHourly()` ist ein leerer Stub | beim Import | `server/services/metrics-service.ts:38-40,106` |
| Metrik-Puffer-Flush | 30 s nach dem ersten gepufferten Wert | schreibt `system_metrics` (pro API-Request `api_response_time`, bei Fehlern `api_error`) | `metricsService.record` | `server/services/metrics-service.ts:10-36` |
| Activity-Log-Flush | 2 s nach erstem Eintrag, sofort bei 50 Einträgen oder Schweregrad `error`/`critical`; Warteschlange max. 5000 | schreibt `activity_logs`; danach pro Zeile Anomalie-Erkennung (Brute Force, Massenaktionen, Impossible Travel, neues Gerät, Spam, Account-Sharing) | `activityLogger.log` | `server/services/activity-logger.ts:37-130,144-152` |
| Auto-Punishment | ereignisgesteuert (kein Timer): bei jeder neu angelegten Anomalie | Regeln aus `auto_punishment_rules` (Standardregeln: Brute Force → Freeze 1 h, kritischer Brute Force → IP-Ban 24 h, Spam → Warnung, wiederholter Spam → Freeze 2 h, API-Abuse → Shadow-Ban 12 h); Cooldown, Eskalation, Kontoalter ≥ 24 h, Dry-Run per `AUTO_PUNISHMENT_DRY_RUN`, Whitelist | `anomalyDetector.createAnomaly` | `server/services/anomaly-detector.ts:284-339`, `server/services/auto-punishment-engine.ts:24-248`, `server/services/auto-punishment-defaults.ts:11-75` |
| Freeze-Ablauf | kein Job; abgelaufenes Freeze wird beim nächsten Request des Benutzers im Ban-Check zurückgesetzt | – | – | `server/middleware/ban-check.ts:104-120` |
| Login-/Passwort-/E-Mail-Fehlerzähler bereinigen | je Zähler alle 10 min (`unref`) | entfernt abgelaufene Einträge der drei `FailureCounter` | Modul-Import `server/auth.ts` | `server/auth.ts:78-80,114-119` |
| Session-Bereinigung | PostgreSQL: `connect-pg-simple` mit Bibliotheks-Standard-Pruning (im Code nicht konfiguriert) + Retention-Job; SQLite: `better-sqlite3-session-store` alle 15 min (`intervalMs: 900000`) | löscht abgelaufene Sessions | `DatabaseStorage`-Konstruktor | `server/storage.ts:193-203`, `server/db-maintenance/retention.ts:61` |
| Erzwungenes Beenden beim Shutdown | 10 s nach SIGTERM/SIGINT | `process.exit(1)`, falls der Server nicht schließt | Signal-Handler | `server/index.ts:268-297` |
| Absturz-Zähler | Fenster 60 s (kein Timer) | ≥10 `uncaughtException` in 60 s → Shutdown | – | `server/index.ts:308-315` |
| Caches (kein Timer) | Settings 5 min TTL, DB-Health 30 s | – | – | `server/services/settings.ts:17-18`, `server/services/db-health.ts:17-25` |
| Stress-Test-Timer (nur während eines Laufs) | CPU-Lag-Monitor, Speicher-Allokation alle 2 s, WebSocket-Flut, 10 s Pause zwischen Tests | belasten den laufenden Server-Prozess | `POST /api/security/stress-test` | `server/services/stress-tests/cpu-stress.ts:26`, `server/services/stress-tests/memory-leak-test.ts:25-44`, `server/services/stress-tests/websocket-stress.ts:62`, `server/services/stress-test-runner.ts:94` |

---

## 6. Umgebungsvariablen

Keine `.env`-Datei ist eingecheckt; es existiert nur `.env.example` (nur die Variablennamen wurden ausgewertet).
`dotenv/config` wird in `server/db.ts:1`, `server/db-maintenance/migrate.ts:6`, `scripts/fix-db-reports.ts:1` und
`scripts/debug-env.ts:3` geladen; `npm run dev` nutzt `--env-file=.env`. „Secret“ = Wert ist vertraulich.

| Variable | Gelesen in | Standard | Pflicht | Wirkung | Secret |
|---|---|---|---|---|---|
| `NODE_ENV` | `server/index.ts:39,248,302`, `server/routes/index.ts:345`, `server/logger/index.ts:212`, `server/services/activity-logger.ts:39,113`, `server/db.ts:781`, `server/db-migrations.ts:176`, `scripts/promote_user.ts:5`, `scripts/db/make-admin.cjs:7` | ungesetzt (Dockerfile/Compose: `production`) | nein | `development`: Vite-Dev-Server, CSP mit `unsafe-inline/eval`, HMR-Upgrades, Exit bei unhandled rejection; Logger: alles außer `production` gilt als Dev (Debug-Level, Konsolenausgabe); `production` ohne `DATABASE_URL` → Abbruch | nein |
| `PORT` | `server/index.ts:254`, `server/vite.ts:52` | `5000` | nein | Listen-Port, HMR-Client-Port | nein |
| `HOST` | `server/index.ts:255` | `0.0.0.0` | nein | Listen-Adresse | nein |
| `TRUST_PROXY` | `server/index.ts:31-36` | ungesetzt (kein Proxy); Compose: `true` | nein | `trust proxy` (s. 1.1 #2) | nein |
| `REQUIRE_HTTPS` | `server/routes/index.ts:115` | `'auto'`; Compose: `false` | nein | `true` → Session-Cookie immer `Secure` | nein |
| `CORS_ORIGINS` | `server/utils/origins.ts:9-14` | leer | nein | zusätzliche erlaubte Origins für CORS mit Credentials und WebSocket | nein |
| `SESSION_SECRET` | `server/index.ts:124-133`, `server/routes/index.ts:98-105`, `server/db-maintenance/secret-box.ts:13`, `server/db-maintenance/secrets-check.ts:46` | – | **ja** (Start bricht ab) | Signatur des Session-Cookies; HKDF-Schlüssel für verschlüsselte Admin-Settings (`smtp_password`); Warnung bei < 32 Zeichen | **ja** |
| `DATABASE_URL` | `server/index.ts:126`, `server/db.ts:120-121,780-822`, `server/db-maintenance/secrets-check.ts:50`, `drizzle.config.ts:5,18`, `scripts/fix-db-reports.ts:10` | – | **ja**, außer `USE_SQLITE=true` | PostgreSQL-/Neon-Verbindung (Laufzeit und Migrationen); `sqlite:<pfad>` als SQLite-Pfad | **ja** (enthält Passwort) |
| `USE_SQLITE` | `server/index.ts:123`, `server/db.ts:16`, `server/storage.ts:193`, alle `server/storage/*.ts`, `server/db-maintenance/*`, `server/services/{settings,db-health,analytics-service,moderator-performance-service}.ts`, `server/migrations/*`, `drizzle.config.ts:3`, Skripte | `false` | nein | SQLite-Modus (better-sqlite3, SQLite-Session-Store) | nein |
| `SQLITE_PATH` | `server/db.ts:118` | `./local.db` | nein | Pfad der SQLite-Datei; Abbruch, wenn im Upload-Ordner (`server/db.ts:842-854`); Rechte 0600 | nein |
| `DB_APP_PASSWORD` | `server/db.ts:35`, `server/db-maintenance/schema.ts:29`, `server/db-maintenance/migrate.ts:30`, `server/db-maintenance/secrets-check.ts:54`; Compose `docker-compose.yml:50,81` | leer | nein | Modus `split`: Rolle `openverse_app` für Laufzeit-Queries, wird von Migrationen angelegt | **ja** |
| `DB_APP_USER` | `server/db.ts:36-41`; Compose `docker-compose.yml:82` | `openverse_app` (Name) | nein | Modus `app-only`: App ohne DDL-Rechte; Name muss `^[a-z_][a-z0-9_]{0,62}$` erfüllen | nein |
| `DB_STATEMENT_TIMEOUT_MS` | `server/db.ts:52` | 15 000 | nein | Statement-Timeout Laufzeit-Pool | nein |
| `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS` | `server/db.ts:53` | 30 000 | nein | Idle-in-Transaction-Timeout | nein |
| `DB_CONNECTION_TIMEOUT_MS` | `server/db.ts:54` | 10 000 | nein | Verbindungs-Timeout | nein |
| `DB_POOL_MAX` | `server/db.ts:55` | 10 | nein | Pool-Größe | nein |
| `INITIAL_OWNER_USERNAME` | `server/db-migrations.ts:182`, `server/auth.ts:131` | – | nein | Bootstrap-Owner; Name für Registrierung/Umbenennung gesperrt | nein |
| `INITIAL_OWNER_PASSWORD` | `server/db-migrations.ts:184` | – | nein (mit Username zusammen) | Passwort des Bootstrap-Owners (≥12 Zeichen) | **ja** |
| `INITIAL_OWNER_EMAIL` | `server/db-migrations.ts:189` | `<username>@localhost` | nein | E-Mail des Bootstrap-Owners | nein |
| `INITIAL_OWNER_RESET_PASSWORD` | `server/db-migrations.ts:190` | `false` | nein | `true` → Passwort des bestehenden Kontos wird überschrieben und Konto zum Owner | nein |
| `AUTO_PUNISHMENT_DRY_RUN` | `server/services/auto-punishment-engine.ts:21` | Code: ungesetzt = **aktiv strafend**; Compose: `true` | nein | `true` → Regeln werden nur protokolliert | nein |
| `AUTO_PUNISHMENT_WHITELIST` | `server/services/auto-punishment-engine.ts:22` | leer | nein | Komma-Liste von Benutzer-IDs, die nie bestraft werden | nein |
| `SENDGRID_API_KEY` | `server/index.ts:136-140`, `server/auth.ts:412,472`, `server/utils/email.ts:4-9` | – | nein | Verifikations-Mails; **ohne** Schlüssel wird jede neue E-Mail sofort als verifiziert markiert | **ja** |
| `REPLIT_DOMAIN` | `server/utils/email.ts:17` | – (ergibt `undefined/verify-email…`) | nein | Basis-URL im Verifikationslink | nein |
| `GROQ_API_KEY` | `server/services/openai.ts:7,25` | – (Mock-Antworten) | nein | Groq-API | **ja** |
| `DATA_RETENTION_DISABLED` | `server/db-maintenance/retention.ts:109` | – | nein | `true` → Retention-Job startet nicht | nein |
| `LOG_LEVEL` | `server/logger/index.ts:214` | `debug` (Dev) / `info` (Prod) | nein | minimales Log-Level | nein |
| `LOG_MAX_SIZE_MB` | `server/logger/index.ts:218` | 50 | nein | Rotationsgröße je Logdatei | nein |
| `RECOVER_OWNER_USERNAME` | `scripts/recover_owner.ts:26` | `owner` | nein (Skript) | Owner-Wiederherstellung | nein |
| `RECOVER_OWNER_EMAIL` | `scripts/recover_owner.ts:27` | `<username>@localhost` | nein (Skript) | dto. | nein |
| `RECOVER_OWNER_PASSWORD` | `scripts/recover_owner.ts:28` | interaktive Abfrage | nein (Skript) | dto. | **ja** |
| alle `USE_*`, `DATABASE_*`, `*SECRET*` | `scripts/debug-env.ts:31-34` | – | – | Diagnose-Skript gibt die ersten 5 Zeichen jedes Werts aus; liest außerdem `.env` und gibt 500 Zeichen maskiert aus (`scripts/debug-env.ts:9-28`) | (betrifft Secrets) |
| `POSTGRES_DB` | `docker-compose.yml:17,23,49,81` | `openverse` | nein | DB-Name | nein |
| `POSTGRES_USER` | `docker-compose.yml:18,23,49,81` | `openverse` | nein | DB-Owner | nein |
| `POSTGRES_PASSWORD` | `docker-compose.yml:19,49,81` | – | ja (Compose) | Passwort des DB-Owners; in `DATABASE_URL` von `migrate` und (ohne `DB_APP_PASSWORD`) `app` | **ja** |
| `APP_PORT` | nur `.env.example` | – | – | wird von keinem Code und nicht von `docker-compose.yml` gelesen (Compose veröffentlicht fest `5000:5000`, `docker-compose.yml:107-108`) | nein |
| `import.meta.env.DEV` (Client) | `client/src/lib/i18n.ts:21` | Vite | – | i18next-Debug | nein |

`vite.config.ts` liest keine Umgebungsvariablen. Das Dockerfile setzt nur `ENV NODE_ENV=production` (`Dockerfile:67`).

---

## 7. Datenspeicher

### 7.1 Datenbank (PostgreSQL bzw. SQLite-Datei)

Tabellen laut `shared/schema.ts`; Fremdschlüssel/Kaskaden gibt es nicht (Löschung per Code, `server/db-maintenance/account-data.ts`).

| Tabelle | Personen- bzw. sicherheitsrelevante Spalten | Datei:Zeile |
|---|---|---|
| `users` | `username`, `email`, `password` (Hash), `role`, `is_admin`, `admin_group_id`, `karma`, `email_verified`, `verified`, `bio`, `display_name`, `location`, `website`, Bild-URLs, `is_private`, `is_frozen`, `frozen_until`, `freeze_reason`, `is_shadow_banned`, `created_at` | `shared/schema.ts:9-38` |
| `session` (PostgreSQL) | `sid`, `sess` (JSON: `passport.user`, `csrfToken`, `authStamp` = SHA-256-Präfix des Passwort-Hashes, `lastSeen`, Cookie-Daten), `expire` | `shared/schema.ts:40-46`, `server/auth.ts:165-175` |
| `verification_tokens` | `token` (SHA-256), `user_id`, `expires_at` | `shared/schema.ts:48-58`, `server/db-maintenance/token-hash.ts:10-12` |
| `posts`, `comments` | Inhalte, `author_id`, `media_url` | `shared/schema.ts:60,78` |
| `messages` | private Nachrichteninhalte, `sender_id`, `receiver_id`, `read` (2 = zurückgehalten) | `shared/schema.ts:152-163`, `server/storage/message-storage.ts:14` |
| `notifications` | `user_id`, `actor_id`, `title`, `message`, `preview` (Auszug aus Nachrichten/Kommentaren) | `shared/schema.ts:121-141` |
| `reports` | `reason`, `reporter_id`, `ip_address` (Altbestand, wird nicht mehr geschrieben, `server/routes/reports.ts:55-62`), `resolved_by` | `shared/schema.ts:91-108` |
| `followers`, `post_likes`, `comment_likes`, `saved_posts` | soziale Beziehungen / private Lesezeichen | `shared/schema.ts:110,165,179,188` |
| `communities`, `community_members`, `community_bans` (`reason`), `community_join_requests` | Mitgliedschaften, Rollen, Sperrgründe | `shared/schema.ts:200,212,225,233` |
| `admin_groups` | `permissions` (JSON-Liste) | `shared/schema.ts:143-150` |
| `activity_logs` | `user_id`, `user_email`, `user_role`, `user_username`, `ip_address`, `ip_country`, `ip_city`, `user_agent`, `device_*`, `session_id`, `device_fingerprint`, `metadata`, `old_value`/`new_value` (bis 10 000 Zeichen) | `shared/schema.ts:241-280`, `server/services/activity-logger.ts:80-105,164-167` |
| `anomaly_events` | `user_id`, `description` (u. a. „IP: …“), `evidence` (JSON mit IP) | `shared/schema.ts:282-303`, `server/services/anomaly-detector.ts:52,56` |
| `bans` | `user_id`, `ip_address`, `ip_range`, `device_fingerprint` (Wert des `ov_device`-Cookies), `reason`, `created_by`, `revoked_by` | `shared/schema.ts:305-331` |
| `auto_punishment_rules`, `auto_punishment_executions` | Regeln; Ausführungen mit `user_id`, `ban_id` | `shared/schema.ts:333,350` |
| `tickets`, `ticket_comments` (`is_internal`), `ticket_status_history` | Supportinhalte, `related_user_id`, `related_url`, interne Notizen | `shared/schema.ts:364-416` |
| `system_metrics` | `dimensions` (u. a. API-Pfad ≤200 Zeichen, Methode, Status) | `shared/schema.ts:418`, `server/middleware/monitoring.ts:14-25` |
| `alert_rules`, `alert_history` | Alarmtexte | `shared/schema.ts:433,446` |
| `bulk_action_logs` | `performed_by`, `target_ids`, `reason` | `shared/schema.ts:462` |
| `notification_preferences`, `themes` (`colors` JSON, ggf. Hintergrund-`fileRef`) | Benutzereinstellungen | `shared/schema.ts:476,494` |
| `admin_settings` | u. a. `smtp_password` (AES-256-GCM, Schlüssel aus `SESSION_SECRET`), `admin_ip_allowlist`, `maintenance_mode`, `session_timeout_minutes`, `data_retention_days` | `shared/schema.ts:502`, `server/services/settings.ts:110-145`, `server/db-maintenance/secret-box.ts:8-45` |
| `creator_analytics`, `community_analytics`, `analytics_snapshots`, `moderator_performance_snapshots` | Kennzahlen pro Benutzer/Moderator | `shared/schema.ts:516,533,548,572` |
| `openverse_schema_migrations` | Migrations-Journal (Dateiname, SHA-256, Zeit) | `server/db-maintenance/sql-migrations.ts:3,19` |

Zugriff: Laufzeit-Pool mit `DATABASE_URL` bzw. Rolle `openverse_app` (DML), Migrationen mit Owner-Rechten
(`server/db.ts:25-41,796-830`). SQLite: Datei (Standard `./local.db`, außerhalb `uploads` erzwungen, Rechte 0600,
`server/db.ts:114-135,842-863`).

### 7.2 Session-Store und Cookies

- PostgreSQL: `connect-pg-simple` auf dem Laufzeit-Pool, Tabelle `session`, `createTableIfMissing: true` (`server/storage.ts:198-202`).
- SQLite: `better-sqlite3-session-store` im selben DB-File (Tabelle `sessions`), Bereinigung alle 15 min (`server/storage.ts:193-197`).
- Cookie `connect.sid` (Standardname, im Code nicht gesetzt): `httpOnly`, `sameSite=lax`, `secure` auto/true, 24 h
  (`server/routes/index.ts:104-120`); neue Session-ID bei Login, Registrierung, Passwortänderung (`server/auth.ts:165-175`).
- Cookie `ov_device` (32 Hex-Zeichen, `httpOnly`, `sameSite=lax`, `secure` = `req.secure`, 180 Tage), gesetzt bei Login/Registrierung,
  genutzt für Geräte-Bans (`server/middleware/ban-check.ts:14-50`).
- Browser-Speicher des Clients: `localStorage` (`sidebar-collapsed`, `i18nextLng`, Theme-Schlüssel, `customTheme`) und
  `sessionStorage` (`isNewUser`) (`client/src/components/layout/AppLayout.tsx:73,86`, `client/src/lib/theme-utils.ts:792-945`,
  `client/src/hooks/use-auth.tsx:71`).

### 7.3 Logdateien

- Verzeichnis `path.join(process.cwd(), "logs")`, Modus 0750, Dateien 0640 (`server/logger/index.ts:10-11,104-110,213`);
  im Container `/app/logs` ohne Volume (`Dockerfile:51-53`).
- Dateien: `combined.log` (alles), `error.log`, `auth.log`, `db.log` (auch `performance`), `access.log` (`http`), `security.log`,
  `business.log`, `system.log`, `dev.log`; JSON-Zeilen; Rotation bei `LOG_MAX_SIZE_MB` (50), 5 ältere Dateien je Name behalten
  (`server/logger/index.ts:93-191,264-302`).
- Inhalte u. a.: `access.log` mit IP, `userId`, Pfad, Status, gekürztem User-Agent (`server/middleware/request-logger.ts:41-50`);
  `auth.log` mit Benutzername/-ID und IP bei Login (`server/auth.ts:534-539`); `security.log` mit CSRF-Fehlern (IP, Pfad) und
  Kontosperren (Namens-Hash) (`server/auth.ts:59-64,514-519`); `data` wird über `redact()` geschrieben (`server/logger/redact.ts:69`).
- Standardausgabe: `[SECURITY]`-Zeilen aus `logSecurityEvent` (`server/utils/logger.ts:20-30`), in Produktion Warnungen/Fehler
  als JSON (`server/logger/index.ts:260-264`), diverse `console.log/error` in Routen; Docker-Logtreiber `json-file`, 5 × 10 MB
  (`docker-compose.yml:1-6`).
- Im Arbeitsverzeichnis liegt ein lokales, per `.gitignore` ausgeschlossenes `logs/`-Verzeichnis mit Dateien früherer Läufe
  (nicht gelesen).

### 7.4 Upload-Verzeichnis

- `uploads/` (siehe Abschnitt 2): Post-Medien (`<ts>-<rand>.<ext>`), Theme-Hintergründe (`theme-bg-u<userId>-…`),
  Profilbilder (`profile-…webp`); öffentlich unter `/uploads/<name>`.
- `uploads/` steht in `.gitignore`, trotzdem ist `uploads/1768573333039-416129528.png` im Repository eingecheckt (`git ls-files uploads`).

### 7.5 Prozess-Speicher (flüchtig)

Rate-Limiter-Zähler, `FailureCounter`-Maps (`server/auth.ts:75-119`), WebSocket-Verbindungen (`server/services/websocket.ts:54`),
Settings-Cache (`server/services/settings.ts:17`), DB-Health-Cache, Activity-Log-Warteschlange (≤5000,
`server/services/activity-logger.ts:29-33`), Metrik-Puffer (ohne Obergrenze, `server/services/metrics-service.ts:7`),
Stress-Test-Sperre (`server/routes/security.ts:18`).

---

## 8. Auffälligkeiten

Stellen, die das Audit genauer prüfen sollte (keine Bewertung):

1. **Kein Endpunkt zur E-Mail-Verifikation**: Tokens werden erzeugt und per SendGrid verschickt, eine Route `/verify-email`
   existiert nicht; ohne `SENDGRID_API_KEY` werden Konten sofort verifiziert. `server/auth.ts:410-414,471-479`,
   `server/utils/email.ts:17`, `server/services/settings.ts:120`.
2. **Uploads ohne Zugriffskontrolle**: `/uploads` liegt vor Session, Ban-Check, Rate-Limit und Logger; Medien privater
   Communities sind für jeden mit Dateinamen abrufbar, mit `Cache-Control: public, immutable` (1 Jahr). `server/index.ts:89-109`.
3. **Upload-Dateien werden nie gelöscht** (Post-Löschung, Report-Auflösung, Konto-Löschung). `server/routes/posts.ts:371`,
   `server/routes/reports.ts:120-126`, `server/routes/admin.ts:320-350`.
4. **Synchrones `fs.existsSync` pro Upload-Request** auf unvalidiertem `req.path`, nur für ein Debug-Log. `server/index.ts:92-94`.
5. **Videos nur per Signatur geprüft**, Typentscheidung nach dem vom Client gesendeten MIME-Typ (MP4 = `ftyp` an Offset 4).
   `server/utils/file-upload.ts:27-30,77-79,161-169`.
6. **Profilbild-URL akzeptiert jede Datei unter `/uploads/`** (auch fremde Dateien oder Videos); Admin-Profil-URLs sind
   Freitext. `server/auth.ts:630-636`, `shared/schema.ts:642-644`.
7. **`PATCH /api/admin/settings/:id` übernimmt `value` ohne Typ-/Formatprüfung** (auch für `admin_ip_allowlist`,
   `maintenance_mode`, `data_retention_days`). `server/routes/admin.ts:529-544`, `server/services/settings.ts:61-85`.
8. **Admin-Rolle ohne Gruppenrecht darf alle Nicht-Owner-Posts/-Kommentare löschen** (unabhängig von `reports`).
   `server/utils/permissions.ts:9-14`, `server/routes/posts.ts:367`, `server/routes/comments.ts:143`.
9. **Report-Auflösung löscht Inhalte ohne Owner-Schutz**, anders als `bulk/posts`. `server/routes/reports.ts:114-126` vs.
   `server/services/bulk-action-service.ts:187-189`.
10. **Admins können andere Admins bannen und löschen** (nur Owner geschützt). `server/routes/admin.ts:312-317,690-695`,
    `server/services/bulk-action-service.ts:70-71`.
11. **Admin-IP-Allowlist gilt nur für `/api/admin`**, nicht für `/api/security` (Stress-Tests), `/api/reports`,
    `/api/tickets` (Staff-Funktionen), Staff-Assets und WebSocket. `server/routes/index.ts:235-251`.
12. **WebSocket-Sockets bleiben nach Ban, Konto-Löschung, Rollenänderung und Idle-Timeout offen** (nur Logout und
    Passwortänderung schließen; Kommentar nennt auch Ban/Löschung). `server/services/websocket.ts:80`, `server/auth.ts:198,567,684`.
13. **WebSocket-Upgrade**: fehlender `Origin` wird akzeptiert; keine IP-/Geräte-Bans, kein Wartungsmodus, kein Rate-Limit,
    kein Verbindungslimit pro Benutzer, kein Heartbeat. `server/routes/index.ts:352-371`, `server/services/websocket.ts:56-63`.
14. **Ban-Check lässt bei DB-Fehler durch** und führt für **jeden** Request (auch statische Dateien, ohne Rate-Limit) eine
    DB-Abfrage aus. `server/middleware/ban-check.ts:125-128`, `server/routes/index.ts:146`.
15. **Brute-Force-Regel kann fremde Konten einfrieren**: Anomalie zählt fehlgeschlagene Logins pro Konto, Standardregel
    friert das Zielkonto 1 h ein (wenn `AUTO_PUNISHMENT_DRY_RUN` nicht `true`; Code-Standard ist „nicht Dry-Run“).
    `server/services/anomaly-detector.ts:17-58`, `server/services/auto-punishment-defaults.ts:11-17`,
    `server/services/auto-punishment-engine.ts:21`, `docker-compose.yml:99`.
16. **Auto-Punishment unvollständig verdrahtet**: `ip_ban` erhält nie eine IP, `hardware_ban` ist erlaubt aber nicht
    implementiert, Schwellen `low`/`medium` fehlen in `severityOrder`; Anomalie-Prüfungen lesen nie geschriebene Felder
    (`ipCountry`, `deviceFingerprint`). `server/services/anomaly-detector.ts:108,153,331-337`,
    `server/services/auto-punishment-engine.ts:57-63,147-219`, `shared/schema.ts:613,619`, `server/services/activity-logger.ts:82-105`.
17. **Stress-Tests laufen im Produktionsprozess** (Speicher-/CPU-Last im selben Prozess, fest kodiertes `localhost:5000`,
    POSTs ohne CSRF-Token, nicht existierende `/api/upload`), Loopback-Requests zählen gegen den `apiLimiter`-Schlüssel der
    Loopback-/Proxy-Adresse. `server/services/stress-tests/memory-leak-test.ts:25-33`,
    `server/services/stress-tests/authentication-stress.ts:33`, `server/services/stress-tests/file-upload-stress.ts:37`,
    `server/routes/security.ts:20-64`.
18. **`system_metrics` wächst mit jedem API-Request** und ist nicht Teil der Retention; Metrik-Puffer ohne Obergrenze.
    `server/middleware/monitoring.ts:14-25`, `server/services/metrics-service.ts:7-24`, `server/db-maintenance/retention.ts:46-63`.
19. **Kommentare und Direktnachrichten laufen nicht durch den Profanity-Filter** (nur Posts). `server/routes/comments.ts:21-38`,
    `server/routes/messages.ts:18-48`, `server/routes/posts.ts:143`.
20. **Login-Body unvalidiert** (`loginSchema` ungenutzt); CSRF-Token-Vergleich mit `!==`. `server/auth.ts:58,511-523`,
    `shared/validation.ts:103`.
21. **Wartungsmodus-Bypass über Altfeld `isAdmin`** (zusätzlich zur Rolle). `server/routes/index.ts:182-183`.
22. **Private Communities**: Liste und Detail (Name, Beschreibung, Bild) für jeden abrufbar; Moderatoren/Owner können Nutzer
    ohne deren Zustimmung als Mitglied/Moderator eintragen. `server/routes/communities.ts:29-37,107-127,393,449`.
23. **NODE_ENV ungesetzt** (z. B. `npm run dev`): Server liefert Produktions-Build, Logger arbeitet im Dev-Modus (Debug-Level);
    Fehler in `serveStatic` erreichen den `globalErrorHandler` nicht (vorher registriert) und gehen an Express'
    Standard-Handler, der bei `env !== 'production'` Stacktraces ausgibt. `server/logger/index.ts:212-214`,
    `server/index.ts:244-252`, `package.json` (`scripts.dev`).
24. **HSTS deaktiviert** (Verlass auf Reverse Proxy). `server/index.ts:65`.
25. **Compose veröffentlicht Port 5000 auf allen Interfaces mit `TRUST_PROXY=true`**; ob Direktzugriffe aus Docker-Netzen
    als „uniquelocal“ vertraut werden, ist zu prüfen. `docker-compose.yml:90,107-108`, `server/index.ts:32-33`.
26. **SQLite-Sessions werden bei Konto-Löschung nicht entfernt**. `server/db-maintenance/account-data.ts:81-84`.
27. **`scripts/debug-env.ts` gibt Präfixe von Secrets und eine maskierte `.env`-Vorschau aus**. `scripts/debug-env.ts:15-20,31-34`.
28. **Rate-Limiter und Fehlerzähler nur im Prozessspeicher** (bei mehreren Instanzen/Neustart zurückgesetzt).
    `server/routes/index.ts:125-131`, `server/auth.ts:75-119`.
29. **Benutzernamen wie `search`, `followers`, `communities` kollidieren mit festen Pfaden** unter `/api/users/…`
    (Username-Regex erlaubt sie). `server/routes/users.ts:134-340`, `shared/validation.ts:14`.
30. **Eingecheckte Upload-Datei** trotz `.gitignore`: `uploads/1768573333039-416129528.png`.
