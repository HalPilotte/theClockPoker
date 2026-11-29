# Desktop and tunnel security contract

Normative for the desktop process. Public distribution is [ADR 0001](../adr/0001-public-distribution.md). The CLI and WinSW builds stay on the baseline HTTP rules except for two names: the CLI data-directory final segment is `theclockpoker-high-hand-clock`, with nothing carried over from a previous directory, and the CLI session cookie name is `clock_session`.

"MUST" and "MUST NOT" are release gates. A test that has not run on the named target is UNVERIFIED until that run is green.

Placeholders in examples are not credentials. `<TUNNEL_TOKEN>`, `<AUD_TAG>`, and `<TEAM_DOMAIN>` are syntax, not values to deploy.

Examples that name a public hostname use `clock.example` for a hostname configured in Tunnel Setup. The app ships no default public hostname.

Amendment. Dialog `window.open` deny-all, from Reviewer's PR #6 gate. The full-URL navigation allowlist is unchanged.

## Listener isolation

Trust class is the listener that accepted the socket. The server MUST NOT classify a request by the `Host` header. `Host` is an allowlist check inside a class the listener already fixed.

The desktop shortcut opens two loopback listeners and no other socket:

| Listener | Bind | Default | Clients |
| --- | --- | --- | --- |
| Local | `127.0.0.1:<localPort>` | 8080 | Controller and TV `BrowserWindow`s |
| Tunnel | `127.0.0.1:<tunnelPort>` | 8081 | The supervised `cloudflared` process only |

`<localPort>` and `<tunnelPort>` MUST differ. Ports below 1024, above 65535, and the ports 5000 and 7000 are refused before listen. Ports 20241 through 20245 are refused as well. Those are `cloudflared`'s default metrics ports. That check is `parseDesktopPort`, for environment and CLI values. Programmatic `port: 0` on `startDesktop()` is the exception in the ephemeral-local-port section. After that bind, the accepting socket's port is the assigned port.

`--lan` and `LAN=1` are the only switches that open a third listener, `0.0.0.0:<lanPort>`, default 8082. The packaged shortcut MUST NOT pass either. A value of `LAN` other than `1` leaves the LAN listener closed. The flag MUST NOT be read from SQLite, from `settings`, or from `config.json`. The LAN listener is its own class. It is not the local class and not the tunnel class. Its host allowlist is `localhost`, `127.0.0.1`, the machine hostname, and each non-internal IPv4 address, each with `:<lanPort>`, and the matching `http://` origins. This contract's tunnel rules do not apply to it, and its sessions are not valid on the other two listeners.

`cloudflared` is a client of `127.0.0.1:<tunnelPort>` only. Pointing it at `<localPort>` is a misconfiguration. The app MUST NOT do it.

SEC-1 covers this.

## Ephemeral local port

`startDesktop()` MAY accept `port: 0` for the local listener when the caller passes it in code, for a test or for embedding. The value is not read from the environment, from `config.json`, from `settings`, or from argv.

When `port` is `0`, `startDesktop()` binds the local listener once, on `127.0.0.1`, with port `0`. It reads the assigned port from `server.address().port`. It derives every URL from that assigned port: the controller URL, the content-window loads, and the status that reports the local port. The local host allowlist and the local origin allowlist use that same assigned port. The handle's `localPort` is the assigned port. Each of those values is the assigned port.

The call does not bind a second time to find a free port. The tunnel port and the LAN port still come from `resolveDesktopPorts`. Each of those ports is the port `parseDesktopPort` chose. The assigned local port MUST differ from both. If `server.address()` does not report an integer port, or reports `0`, or reports the tunnel port or the LAN port, `startDesktop()` closes the listeners and fails.

`port` MAY be omitted. Omitted, the local port is the one `parseDesktopPort` already chooses. The only programmatic value this section accepts is `0`. Any other `port` value is refused before listen.

User-facing config, environment variables, and CLI parsing stay on `parseDesktopPort`. The accepted range stays 1024 through 65535. `parseDesktopPort` rejects `0`. `THECLOCKPOKER_LOCAL_PORT=0` is refused before listen. The refusals for 5000, 7000, and 20241 through 20245 stay.

An ephemeral local port is not allowed while the tunnel is enabled. The tunnel is enabled when a tunnel token is configured. `port: 0` in that case is refused before listen, and the call leaves no listening socket.

A test that calls `startDesktop()` and needs a free local port MUST pass `port: 0`. It MUST NOT probe: listen, read a port, close, and pass that port in. A test that asserts a refused or colliding configured port still passes that port through the environment. A test that enables the tunnel does the same, because `port: 0` is refused while the tunnel is enabled. A packaged process has no `port` argument. The packaged harness and the packaged smoke still pass environment ports through `parseDesktopPort`, which rejects `0`.

SEC-19 covers this.

## Host allowlist, per listener

Every request MUST include `Host`. Comparison lowercases the hostname. A trailing dot is a mismatch, not a hostname to strip. `clock.example.` does not match `clock.example`. Userinfo, whitespace, and a second host value are mismatches.

| Listener | Host values that pass | Anything else |
| --- | --- | --- |
| Local | `127.0.0.1:<localPort>`, `localhost:<localPort>` | 421 `bad_host` |
| Tunnel | Each configured public hostname, plus that hostname with `:443`. | 421 `bad_host` |

A 421 on the tunnel listener MUST NOT skip Cloudflare Access on a retried interpretation, and MUST NOT apply local-listener privileges. A 421 on the local listener MUST NOT apply tunnel-listener privileges. In particular:

- Tunnel listener, `Host: 127.0.0.1:<localPort>` → 421.
- Tunnel listener, `Host: 127.0.0.1:<tunnelPort>` → 421.
- Tunnel listener, `Host: localhost:<tunnelPort>` → 421.
- Local listener, `Host: clock.example` → 421.

This status supersedes the baseline 403 `bad_host` for the desktop process. The CLI build keeps 403 until it is moved onto this contract.

The Cloudflare public hostname's HTTP Host Header override MUST be left unset. The origin then sees the browser's `Host`.

SEC-1 and SEC-7 cover the cross-listener cases.

## Cloudflare Access JWT

A request on the tunnel listener, after its Host check has passed, MUST present `Cf-Access-Jwt-Assertion` unless the matched route is one of the display exemptions below and `tunnel_display_public` is true. The server verifies that header. It MUST NOT authenticate the request from `Cf-Access-Authenticated-User-Email`, from any other `Cf-Access-*` header, or from a cookie Cloudflare set.

A request on the local listener MUST NOT require an Access JWT and MUST NOT treat a presented JWT as a reason to change class.

Verification order, tunnel listener only:

1. Reject a missing header with 401 `access_required`, unless the exemption applies.
2. Read the JOSE header. `alg` MUST be `RS256`. `none`, `HS256`, and any other `alg` fail with 401 `access_invalid` before any signature work. A malformed token fails the same way.
3. Resolve the key by `kid` from the JWKS at `https://<teamDomain>.cloudflareaccess.com/cdn-cgi/access/certs`. `<teamDomain>` is the configured team subdomain, a single DNS label matching `^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`. The URL is built by the server. The renderer and the token MUST NOT supply a URL.
4. JWKS is fetched over HTTPS with certificate validation and a 5 second timeout. A cached document older than 1 hour is stale and MUST NOT be used. An unknown `kid` forces at most one refresh for that `kid` in any 60 second window. Further unknown `kid`s in that window fail with 401 `access_invalid` and MUST NOT start another fetch. If the fetch fails and the cache is fresh and contains the `kid`, the cache is used. If the fetch fails and the only copy is stale or does not contain the `kid`, the result is 401 `access_invalid`. Fail closed.
5. Verify the RS256 signature. Then check claims, in this order, all of them:
   - `iss` equals `https://<teamDomain>.cloudflareaccess.com` exactly.
   - `aud` contains the configured audience tag. `aud` may be a string or an array. The tag MUST match one element exactly. A prefix match is a failure.
   - `exp` is in the future, with 60 seconds of skew. 61 seconds past `exp` is a failure.
   - `nbf`, when present, is not in the future beyond 60 seconds of skew. A missing `nbf` is accepted.
6. Only then is the JWT verified. The `sub` claim and `CF-Connecting-IP` become eligible for rate-limit keying on the tunnel listener. The email header is still not an input to the allow decision. The `email` claim inside the verified JWT may be stored with the session. The header may not.

JWT failures MUST NOT call `scrypt` and MUST NOT increment either PIN failure counter. The server MUST NOT log the token, the signature, or the email header.

Tests use a local JWKS stub. They MUST NOT call the live Cloudflare endpoint. A live fetch is UNVERIFIED until it has been run.

SEC-2, SEC-3, and SEC-4 cover this.

## Route scoping

Exemptions and blocks are decided on the route the server matched, after routing. They are not decided on a raw URL prefix. `GET /display/../control`, `GET /display%2e%2e/control`, and `GET /display/check` are not the route `GET /display`. `GET /api/branding/top-left/../top-right` is not a branding read.

| Matched route | Local listener | Tunnel listener |
| --- | --- | --- |
| `/control` | Served. Writes require a session minted on this listener and an allowlisted Origin. No Access JWT. | Access JWT required. Without an active tunnel PIN session bound to that JWT `sub`, the response is the static PIN-prompt shell (200) and it embeds no history rows and no session schedule. With that session, the controller page. Writes also require that session, and Origin `https://clock.example`. |
| `GET /control/history` | Served under the same local rules as `/control`. This listener does not add a tunnel PIN gate. | Access JWT required. Without an active tunnel PIN session bound to that JWT `sub`, the response is the PIN-prompt shell (200) with zero history or schedule data. With a matching session, the history page. |
| `/setup`, `/setup/*` | Same as local `/control`. | Access JWT required. Without a matching tunnel PIN session, the PIN-prompt shell (200) with zero schedule data. With a matching session, the setup page. |
| `GET /api/history` | Same read rule as local `/control`. | Access JWT required and an active tunnel PIN session whose stored `sub` matches that JWT. A missing or mismatched session is `401 no_session`. |
| `GET /api/sessions`, `GET /api/schedules` | Same read rule as local `/control`. | Same gate as `GET /api/history`. These are the session-schedule reads. |
| `/api/*` except the GETs named below and the reads named above | Same as `/control`. | Same as `/control`. A response that carries session schedules or history still requires the matching tunnel PIN session (`401 no_session` when it is missing or mismatched). |
| `GET /display` | Served. No session. No JWT. | Access JWT required, unless `tunnel_display_public` is true. |
| `GET /api/state` | Served. No session. No JWT. The body is the active display state only: no session-schedule list and no history rows. | Access JWT required, unless `tunnel_display_public` is true. Same display-only body. |
| `GET /api/events` | Served. No session. No JWT. Heartbeat 15 seconds, and in every case 30 seconds or less. The payload is the same display state as `GET /api/state` (`GET /events` is the same feed). | Same JWT rule as `GET /display`. Same heartbeat cap. Same display-only payload. |
| `GET /api/branding/:slot` | Served when the file exists. 404 when it does not. No session. | Same JWT rule as `GET /display`. 404 when unset. |
| `PUT /api/branding/:slot`, `DELETE /api/branding/:slot` | Full local write gate. | Full tunnel write gate, including the Access JWT. |
| `POST /display/check` | Baseline rules: 4096 byte cap, unknown keys rejected, 50-entry in-memory ring, missing Origin allowed, a present Origin must be allowlisted, rate limit, never stored in SQLite, never echoed as HTML. | 403 `tunnel_blocked`. A valid JWT does not change this. The flag does not change this. |

`:slot` on a branding route is exactly `top-left` or `top-right`. Any other value, including `..`, an encoded slash, or an empty segment, is 400 or 404 and MUST NOT touch the filesystem.

`tunnel_display_public` defaults to false. It lives in `config.json`. It is written only by `display:setPublicBypass` on the open tunnel dialog, and that write MUST go through `writeConfigObject` in `src/config-file.ts`. In the desktop process that function MUST refuse unless `theclockpoker.sqlite` already exists in `<dataDir>`. No HTTP route writes it. The Controller preload does not expose it. A copied `theclockpoker.sqlite` cannot turn it on. When the flag is true, only `GET /display`, `GET /api/state`, `GET /api/events`, and `GET /api/branding/:slot` for the two logo slots skip the JWT check. Those responses still contain no PIN and no player names.

Static assets required by a page follow the page that references them, by matched route, not by prefix. `/control.js` and `/setup.js` always require a JWT on the tunnel listener. A new asset defaults to the stricter class.

SEC-5 covers this, including the path-bypass cases.

## Session cookie and session binding

The session token is 32 random bytes from `node:crypto`, stored in process memory, not derived from the PIN. The cookie value is 43 base64url characters. The desktop cookie name is `sid`. The CLI cookie name is `clock_session`. No `Domain` attribute. The old CLI cookie name is not read. Sessions do not survive a restart.

A session records the listener class that minted it. A tunnel session also records the verified JWT `sub`, and the `email` claim if the verified token carried one. A request on a different listener MUST NOT accept the cookie. A tunnel request whose verified `sub` differs from the stored `sub` MUST NOT accept the cookie (401 `no_session`). The email header is not compared, because it is not authenticated.

| Listener | `Set-Cookie` attributes |
| --- | --- |
| Tunnel | `Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200` |
| Local | `HttpOnly; SameSite=Strict; Path=/; Max-Age=43200` |

`SameSite=Lax` on the tunnel cookie is required. Cloudflare Access returns the browser with a top-level cross-site redirect. `SameSite=Strict` drops the cookie on that redirect. `Lax` is sent on the top-level GET and withheld on a cross-site POST. The local cookie stays `Strict` because that window never crosses a site.

The attribute set is chosen from the listener, not from `Host`. A local response MUST NOT include `Secure`. A tunnel response MUST include `Secure` and MUST NOT use `Strict`.

On the desktop, a successful PIN change over the pin dialog drops every in-memory session immediately. The CLI build keeps the previous rule: `npm run pin:set` does not affect a running CLI process.

SEC-6 covers the attributes and the cross-listener rejection.

## Origin and CORS

Allowlisted origins, after the listener class is fixed:

| Listener | Origin that a write may present |
| --- | --- |
| Local | `http://127.0.0.1:<localPort>` or `http://localhost:<localPort>`, exact scheme, host, and port |
| Tunnel | `https://clock.example` exactly, where `clock.example` stands for the configured public hostname |

A write is any method other than GET or HEAD. A missing Origin on a write is 403 `bad_origin`, except `POST /display/check` on the local listener, where a missing Origin is allowed. A present Origin that differs in scheme, host, or port is 403 `bad_origin` on every write, including local `POST /display/check`. `http://clock.example` is a foreign origin. `https://clock.example.evil.example` is a foreign origin. `https://www.clock.example` is a foreign origin unless a later record adds that name. This record does not.

The server MUST NOT send an `Access-Control-*` header on any response. `OPTIONS` returns 404.

SEC-7 covers this.

## Rate limiting and client IP

The PIN delay schedule below is counted per listener class. The local counter and the tunnel counter MUST NOT be the same numbers. Bad PINs on the tunnel listener MUST NOT move the local lockout, and the reverse.

On each class, separately:

- One login in flight per client key. A second `POST /api/session` for that key returns 429 `login_in_progress` and does not increment the failure counter.
- Delays before the failure response: 0.5s, 1s, 2s, 4s, 8s, 16s, then 30s.
- 20 failed logins within a rolling 15-minute window on that class trigger a 5-minute lockout of that class only (423 `locked`). The other class stays up. The counter clears on a successful login on that class or when that class's lockout ends.
- The 100th failure on that class since process start returns 503 `writes_locked` for that class and logs `ALERT writes locked after 100 PIN failures since start. Reset from this console.` The desktop reset is the pin-dialog IPC, which clears both classes. It is not an HTTP route. The CLI reset stays `reset-writes` or a service restart, and the CLI still has one counter because it has one listener.

The client key is chosen as follows, and no other way:

1. On the tunnel listener only, if the socket address is `127.0.0.1` or `::ffff:127.0.0.1`, AND the Access JWT on this request verified, AND `CF-Connecting-IP` is a single valid IP literal, the key is that IP.
2. Else on the tunnel listener only, if the socket is loopback AND the JWT verified AND the `sub` claim is a non-empty string, the key is `sub:` plus that claim.
3. Else the key is the listener class plus the socket address. The local listener's key is `local:sock:` plus the socket. The tunnel listener's key is `tunnel:sock:` plus the socket.

`X-Forwarded-For` MUST NOT be read. `CF-Connecting-IP` on a request whose JWT did not verify MUST NOT be read. `CF-Connecting-IP` on the local listener MUST NOT be read. More than one `CF-Connecting-IP` header, or a value that is not one IP literal, falls through to the socket key.

JWT failures are not PIN failures. They do not move these counters.

SEC-8 and SEC-9 cover this.

## Response headers

On every response from the tunnel listener the server MUST send:

| Header | Value |
| --- | --- |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` |
| `X-Frame-Options` | `DENY` |
| `Content-Security-Policy` | the policy below, as one exact string |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `no-referrer` |

The CSP string is:

```text
default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; media-src 'self'; manifest-src 'self'; worker-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'
```

`manifest-src 'self'` is required so the controller web manifest can load. No `unsafe-inline`. No `unsafe-eval`. If a page only works with either, the script or the style moves into a file. The policy is not loosened to keep an inline handler. A hash exception is a contract change, not a code comment.

`GET /api/branding/:slot` does not use this document policy. Its headers are in the branding section.

`Cache-Control: no-store` is required on `/control`, `/control/*`, `/setup`, `/setup/*`, and on every response to a request that presented a valid session cookie, except a branding GET that satisfies the immutable-cache rule below. That includes both listeners.

On local-listener responses the same set is required except `Strict-Transport-Security`, which MUST NOT be sent.

The Cloudflare zone MUST have a cache rule that bypasses cache when the hostname equals the configured public hostname. A `Cache-Control` response from Fastify is not a substitute for that edge rule. SSE and `/control` MUST NOT be edge-cached. Branding GETs are the exception the browser caches by content hash. The edge bypass still applies to them, so a replaced logo is not stuck at the edge. A repeated `GET /control` MUST NOT return `cf-cache-status: HIT`. `BYPASS` or `DYNAMIC` passes. The dashboard click-path is UNVERIFIED until that check has been run.

SEC-10 covers the document headers.

## Electron window and IPC

Every `BrowserWindow` the app creates MUST be constructed with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, and `webSecurity: true`. A packaged app MUST NOT open DevTools.

Permission and navigation, on `session.defaultSession` and on every window:

- `setPermissionRequestHandler` calls its callback with `false` for every permission.
- `setPermissionCheckHandler` returns `false` for every permission.
- `will-attach-webview` prevents the default. No `<webview>` attaches.
- `setWindowOpenHandler` denies every popup. On a dialog window the handler returns `{ action: 'deny' }` for every URL, with no exceptions and no allowlist. Dialogs never need child windows. The rule is in the dialog-protocol section.
- `will-navigate`, `will-redirect`, and `will-frame-navigate` cancel the event unless the target passes the origin check below. Dialog windows use the allowlisted URL in the dialog-protocol section instead of that origin check.

The origin check parses with `new URL`. It compares `parsed.origin` to the single origin that window is allowed to load. A throw from the parser is a denial. The check MUST NOT be `String.startsWith` or any other prefix test. `http://127.0.0.1:8080.evil.example` and `http://127.0.0.1:8080@evil.example` fail.

Content windows and dialog windows do not share a preload.

The Controller and TV windows load `http://127.0.0.1:<localPort>/...`. Their allowed origin is that origin. Their preloads MUST NOT expose `pin:set`, `pin:reset`, `tunnel:set`, `tunnel:clear`, `display:setPublicBypass`, or any other write. The Controller preload may expose one read, `getTunnelStatus`, returning `{ remote: "up" | "down" }`, and the Setup control in the dialog-protocol section that opens the PIN dialog. That call takes no arguments and returns nothing. The preload exposes nothing else. The main-process handler for that call is in the dialog-protocol section: it checks the controller window id, it runs only when no staff PIN is set, and a second call focuses the open PIN dialog. The TV preload exports no IPC methods. Every preload that exposes a bridge does so as `theclockpoker` (`contextBridge.exposeInMainWorld`). The retired bridge name is not exposed. Open, move, and fullscreen for the TV are main-process menu clicks, not page IPC.

PIN setup, lock-reset confirmation, and tunnel configuration are separate windows, and the shape is the same on every platform. Each is a titled window with the native close button. `parent` is the controller, for z-order. `modal` is false. The window is not a sheet and it is not app-modal. `resizable` is false. `useContentSize` is true. The content size is large enough that the in-bounds check in [the packaged E2E harness](../contracts/packaged-e2e-harness.md) holds at the default font. The content size is not a fixed 440 by 360. Each dialog is single-instance: opening it again focuses the existing window. Closing the controller closes any open dialog. The navigation rules, the `window.open` deny-all, the preload split, and the sender-id check are unchanged. Each loads its allowlisted `clockdialog://app/` URL from the dialog-protocol section. None of them calls `loadFile`. None of them loads `http://127.0.0.1`, any other `http:` or `https:` URL, or a `file:` URL. A dialog denies document navigation away from its own allowlisted URL. Every dialog window's `setWindowOpenHandler` returns `{ action: 'deny' }` for every URL, including that allowlisted URL. There is no `window.open` allowlist. The content-window origin check in this section is not the dialog navigation check: the three dialogs share an origin, and the navigation allowlist is one full URL. Each dialog has its own preload, and that preload exposes only the channels that dialog needs.

The main process keeps the `BrowserWindow.id` of each open dialog and deletes it on close. A handler for `pin:set`, `pin:reset`, `tunnel:set`, `tunnel:clear`, or `display:setPublicBypass` MUST ignore the call unless `BrowserWindow.fromWebContents(event.sender)?.id` equals the id recorded for that dialog. URL, prefix, and `event.senderFrame.url` are not the check. A missing window returns no write. The open-PIN-dialog handler uses that same id expression, compared to the controller window that hosts Setup. Its other rules are in the dialog-protocol section.

`pin:set` accepts two strings (entry and confirm). It writes `<dataDir>/config.json` only when both match and the PIN shape is 4 to 12 ASCII digits (`/^\d{4,12}$/`). `pin:set` rejects a trivial PIN with `{ ok: false, error: "invalid_pin" }` and writes nothing. A trivial PIN is all-identical digits (`/^(\d)\1+$/`, such as `0000`, `1111`, or `000000`) or a value that is or contains a strictly ascending or descending consecutive-digit run of length 4 or more (such as `0123`, `1234`, `6789`, `9876`, `3210`, `012345`, or `123456`). The denylist applies only to `pin:set`. Login does not apply it, so a PIN already stored is accepted when the hash matches. The lockout ladder is unchanged. The write is `open(tmp, 'wx', 0o600)`, then the bytes, then fsync, then rename. On Windows the restrictive ACL (inheritance off, current user and Administrators, no Everyone and no Users) is applied to the temp file before the hash bytes are written. An ACL failure writes no hash. The handler then replaces the in-memory hash and clears every session. The reply is `{ ok: true }` or `{ ok: false, error: "invalid_pin" | "mismatch" | "io" | "forbidden" }`. The reply MUST NOT contain the PIN or the hash.

`pin:reset` clears both classes' 100-failure hard stops. It has no HTTP equivalent. A route scan MUST show no route that sets a PIN, writes a token, writes `tunnel_display_public`, or clears the hard stop.

`tunnel:set` accepts `{ token, teamDomain, audience, displayPublic }`. `token` may be an empty string, which deletes the stored token and stops the child. When `safeStorage.isEncryptionAvailable()` is true, the token is stored only as `safeStorage.encryptString` bytes in `<dataDir>/tunnel-token.bin`, and `<dataDir>/tunnel-token` MUST NOT exist afterward. When `safeStorage` is not available, the plaintext file is written with the same atomic `0600` / ACL write, one line, and the Controller shows a warning. `teamDomain` MUST match the DNS-label grammar in the JWT section. `audience` is a non-empty string of at most 128 characters with no whitespace. `displayPublic` is a boolean and is written only through this dialog. Team domain, audience, and the flag are stored in `config.json`. The token MUST NOT be stored in `config.json` and MUST NOT be stored in SQLite.

`tunnel:clear` deletes the blob and the plaintext file, if either exists, and stops the child.

`getTunnelStatus` returns `{ remote: "up" | "down" }`. It MUST NOT return the token.

After pack, and before code signing, the Electron fuses MUST be set to:

| Fuse | Value |
| --- | --- |
| `RunAsNode` | disabled |
| `EnableNodeCliInspectArguments` | disabled |
| `EnableNodeOptionsEnvironmentVariable` | disabled |
| `OnlyLoadAppFromAsar` | enabled |
| `EnableEmbeddedAsarIntegrityValidation` | enabled |
| `EnableCookieEncryption` | enabled |
| `GrantFileProtocolExtraPrivileges` | disabled |

Flipping a fuse after signing invalidates the signature. SEC-11 reads the packaged binary and compares each fuse.

SEC-11 and SEC-12 cover this.

## Dialog protocol (`clockdialog:`)

The PIN, Reset, and Tunnel dialogs are served on the privileged scheme `clockdialog:`. `GrantFileProtocolExtraPrivileges` is disabled, so `file://` cannot read files inside `app.asar`. That is why those three dialogs rendered blank in the 0.1.0 build. The fuse stays disabled. This scheme is how a dialog reads its document, its script, and its stylesheets from inside the asar.

Two alternatives are rejected.

| Alternative | Why it is rejected |
| --- | --- |
| Serve the dialogs from the http controller origin | That origin is reachable through the tunnel and the LAN, and these pages carry a privileged preload. |
| `asarUnpack` the dialog files | The files sit outside asar integrity, where they can be tampered with. |

1. The scheme is registered with `protocol.registerSchemesAsPrivileged` before the `ready` event, and before `app.whenReady()` runs the window setup. The privileges object is exactly `{ standard: true, secure: true }`. `bypassCSP`, `corsEnabled`, `supportFetchAPI`, `allowServiceWorkers`, `stream`, and `codeCache` are not set.

2. The only host is `app`. Documents load from `clockdialog://app/`. The handler accepts GET only. `protocol.handle` on this standard scheme receives a URL Chromium has already canonicalized. Dot segments are resolved, including a `%2e` dot segment, and `\` has already become `/`. The handler looks up only the canonical `new URL(request.url).pathname`, as an exact key in the static map below. It does not read the raw request string, and it does not undo that canonicalization. Each map value is a hard-coded path under `app.getAppPath()`. The handler MUST NOT call `path.join`, `path.resolve`, or `path.normalize` with any string taken from the request. A literal map value joined to `app.getAppPath()` is the path. The pathname is a lookup key, not a path segment.

| Pathname | Path under `app.getAppPath()` | `Content-Type` |
| --- | --- | --- |
| `/pin.html` | `electron/dialogs/pin.html` | `text/html; charset=utf-8` |
| `/reset.html` | `electron/dialogs/reset.html` | `text/html; charset=utf-8` |
| `/tunnel.html` | `electron/dialogs/tunnel.html` | `text/html; charset=utf-8` |
| `/pin.js` | `electron/dialogs/pin.js` | `text/javascript; charset=utf-8` |
| `/reset.js` | `electron/dialogs/reset.js` | `text/javascript; charset=utf-8` |
| `/tunnel.js` | `electron/dialogs/tunnel.js` | `text/javascript; charset=utf-8` |
| `/dialog.css` | `electron/dialogs/dialog.css` | `text/css; charset=utf-8` |
| `/theme.css` | `dist/public/theme.css` | `text/css; charset=utf-8` |

The dialog documents MUST reference those pathnames. `../../public/theme.css` is not a key. A map hit returns 200 and the file bytes. The main process reads the mapped file. The renderer does not use `file://`.

Security is the exact map. A canonical pathname that is not one of those eight keys is a 404. A pathname that is a key is still a 404 when the host, method, query, or fragment rule below fails. A traversal that canonicalizes onto a key, and passes those rules, returns that key's file, which is inside the map, and returns no other file.

The handler returns 404 with an empty body, and reads no file, when any of these is true of the canonical URL:

- The pathname is not an exact key.
- The pathname still contains `%` or `\`.
- The host is not `app`.
- The method is not GET.
- The query is non-empty.
- The lookup uses a fragment. A fragment is not a key and MUST NOT choose a file.

A query or a fragment MUST NOT be written into the filesystem path.

These are the results for URLs as Chromium delivers them to the handler:

| Request Chromium canonicalizes | Arrives as | Handler |
| --- | --- | --- |
| `clockdialog://app/pin.html/../reset.html` | pathname `/reset.html` | 200, the reset document. Inside the map. Not a 404. |
| `clockdialog://app/%2e%2e/pin.html` | pathname `/pin.html` | 200, the PIN document. Inside the map. Not a 404. |
| `clockdialog://app/pin.html\../reset.html` | `\` became `/`, then `..` resolved, pathname `/reset.html` | 200, the reset document. Inside the map. Not a 404. |
| `clockdialog://App/pin.html` | host lowercased to `app`, pathname `/pin.html` | 200, the PIN document. |
| `clockdialog://localhost/pin.html` | host `localhost` | 404, empty body. |
| `POST` `clockdialog://app/pin.html` | method is not GET | 404, empty body. |
| `clockdialog://app/nope.html` | pathname `/nope.html` | 404, empty body. |
| `clockdialog://app/pin%2ehtml` | pathname `/pin%2ehtml`, which still contains `%` | 404, empty body. |
| `clockdialog://app/pin.html?x=1` | non-empty query | 404, empty body. |

The pure lookup function is what the handler calls with the URL it was given. Unit tests of that function pass it raw strings and assert its return value. Those tests are unit tests of the function. They are not proof of the URL Chromium puts on `request.url`. `new URL` on a raw `clockdialog:` string resolves `..` and `%2e%2e`, and it does not treat the scheme as special, so a raw `\` stays in the pathname:

| Raw string passed to the pure lookup function | Result of that function |
| --- | --- |
| `clockdialog://app/pin.html/../reset.html` | key `/reset.html`, the reset file |
| `clockdialog://app/%2e%2e/pin.html` | key `/pin.html`, the PIN file |
| `clockdialog://app/pin.html\../reset.html` | pathname still contains `\`, 404, empty body |
| `clockdialog://app/%5creset.html` | pathname still contains `%`, 404, empty body |
| `clockdialog://app/pin.html#note` | fragment-driven lookup, 404, empty body |

3. Every response, including that 404, sends an explicit `Content-Type`, `X-Content-Type-Options: nosniff`, and the CSP string from the response-headers section as `Content-Security-Policy`. The 404 `Content-Type` is `text/plain; charset=utf-8` and the body is empty. The dialog documents keep that same CSP as a meta tag. Loosening the CSP, including a hash exception, is a new ruling in this contract. It is not a code comment.

4. The handler is `protocol.handle('clockdialog', handler)` on the dialog windows' session only. That session is not `session.defaultSession`. The call is not made on `session.defaultSession`. The dialog session is `session.fromPartition` with a partition name that has no `persist:` prefix. The partition is in memory. It writes no cookies, cache, or other session data to disk. The controller window, the display window, and the history window do not use the dialog session. A page in those windows, and any `http:` origin or other remote origin, MUST NOT be able to navigate to, frame, fetch, or `window.open` a `clockdialog:` URL.

Before the first dialog loads, the dialog session's `setPermissionRequestHandler` calls its callback with `false` for every permission, and its `setPermissionCheckHandler` returns `false` for every permission, the same as `session.defaultSession`. `will-attach-webview` on that session's contents prevents the default, and that denial is in place before the first dialog loads.

The full-URL navigation allowlist applies on each dialog window, on `will-navigate`, `will-redirect`, and `will-frame-navigate`. Each dialog's allowlisted URL is the one document it loads: `clockdialog://app/pin.html`, `clockdialog://app/reset.html`, or `clockdialog://app/tunnel.html`. The window loads that URL. Navigation to that exact URL is allowed. Every other navigation target is denied. The check parses with `new URL` and compares the full URL, not `parsed.origin` alone. A throw from the parser is a denial. A document navigation from the PIN dialog to `clockdialog://app/reset.html` is denied, including when the browser URL was `clockdialog://app/pin.html/../reset.html` and the handler would have served the reset document. A GET of another row in the map is a subresource on `clockdialog://app`. It is not a navigation. That subresource may be the other map file. It is never a file outside the map.

Every dialog window's `setWindowOpenHandler` returns `{ action: 'deny' }` for every URL. There is no exception and no allowlist. That includes the dialog's own exact URL, another `clockdialog://app/` URL, an `https:` URL, and `about:blank`. Dialogs never need child windows. A child window created by `window.open` would get only the session-wide guards, not the per-window content guards (`attachContentsGuards`) or the navigation allowlist. Deny-all removes that gap. The risk was low, because the pages are static and `script-src` is `'self'`, and denying costs nothing.

5. Dialog `webPreferences` stay the factory in the Electron window section, including `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, and `webSecurity: true`. The fuses stay the table in that section. `GrantFileProtocolExtraPrivileges` stays disabled.

6. Tests that are part of this rule:

- Handler unit tests for each canonical rejection: host other than `app`, method other than GET, pathname outside the map, a canonical pathname that still contains `%`, a canonical pathname that still contains `\`, a non-empty query, and a fragment-driven lookup. Each of those is 404 with an empty body and reads no file.
- Unit tests of the pure lookup function for the raw strings in the table above. The test name or the assertion text says they are unit tests of that function, not proof of what the browser delivers. A raw `..` or `%2e%2e` that `new URL` resolves onto a key returns that key. A raw `\` that `new URL` leaves in the pathname is 404.
- A packaged end-to-end check that the PIN, Reset, and Tunnel dialogs are each non-blank, and a check that a controller page cannot load `clockdialog://app/pin.html`.
- A packaged end-to-end real-boundary check, from a dialog window. It attempts the traversal and encoded forms (`clockdialog://app/pin.html/../reset.html`, `clockdialog://app/%2e%2e/reset.html`, a `\` form, and `clockdialog://app/pin%2ehtml`). None of them serves a file outside the map. A cross-dialog document navigation is blocked by the full-URL navigation allowlist: the PIN window stays on `clockdialog://app/pin.html`.
- A unit test that the dialog `setWindowOpenHandler` returns `{ action: 'deny' }` for the dialog's own exact URL, for another `clockdialog://app/` URL, for an `https:` URL, and for `about:blank`. For the PIN dialog those four are `clockdialog://app/pin.html`, `clockdialog://app/reset.html`, `https://example.com`, and `about:blank`. The reset and tunnel handlers deny their own exact URLs the same way.
- A packaged end-to-end assertion that `window.open` called from a dialog page creates no new `BrowserWindow`. The window count is unchanged. The call logs no error that the packaged E2E harness fail rules would trip on. If that deliberate `window.open` triggers one console error, the test expects that message and the harness allowlist holds exactly that one message for this case. The console-error rule stays on. The allowlist is not widened past that message, and it is not turned off.

7. When no staff PIN is set, the PIN requirement for writes stays. A missing PIN does not open the write gate. The server still rejects the write. Setup shows a visible error whose text is `A staff PIN must be set.`, and a control that opens the PIN dialog. Both are visible on Setup without a session, while no staff PIN is set. They are not placed only inside a panel that stays hidden until a PIN session exists. A rejected write does not clear the error. The failure is never silent. The control does not submit a PIN. It asks the main process to open `clockdialog://app/pin.html`. The Controller preload may expose that one call, as the Electron window section says. The call takes no arguments and returns nothing.

The main-process IPC handler for that call:

1. It acts only when `BrowserWindow.fromWebContents(event.sender)?.id` equals the id of the window that hosts Setup, the controller window. This is the same sender check as the write channels. URL, prefix, and `event.senderFrame.url` are not the check. Any other sender, including a missing window, opens no window.
2. It does nothing unless no staff PIN is set. The main process evaluates that at call time. A staff PIN that is already set opens no window. Changing an existing PIN stays on the Security menu only.
3. It is single-instance. If the PIN dialog is already open, the handler focuses that dialog and does not open another. A second call leaves exactly one PIN dialog window.

SEC-18 covers this.

## Room branding asset uploads and serving

Logos are optional. The slots are `top-left` and `top-right`. No built-in room-brand image and no built-in third-party image exist. An unset slot leaves that corner blank. A missing `<dataDir>/branding/` directory is the same as both slots unset. The clock still runs. The application icon is the original mark shipped with the app. It is not a corner-logo upload. The vector master `build/icon-source.svg` is source only: it is not shipped, not served, and not accepted by these upload routes. SEC-15's raster-only rule for uploads is unchanged.

| Method | Role |
| --- | --- |
| `PUT /api/branding/:slot` | Upload or replace. The body is the raw image bytes. There is no multipart parser. |
| `DELETE /api/branding/:slot` | Delete that slot. |
| `GET /api/branding/:slot` | Serve the current file, or 404 when unset. |

`:slot` is the enum above and nothing else.

`PUT` and `DELETE` take the full write gate of `/setup` on the listener that accepted them. On the local listener that is a session minted on the local listener, an exact Origin match, and the local Host allowlist. On the tunnel listener that is all of those for the tunnel class, plus a verified Access RS256 JWT. `GET` follows the `GET /display` row in the route table.

The body is identified by magic bytes at the start of the payload. `Content-Type` and any filename MUST NOT be consulted.

| Format | Magic | Stored extension | Served `Content-Type` |
| --- | --- | --- | --- |
| PNG | `89 50 4E 47 0D 0A 1A 0A` | `png` | `image/png` |
| JPEG | `FF D8 FF` | `jpg` | `image/jpeg` |
| WebP | `RIFF` at offset 0 and `WEBP` at offset 8 | `webp` | `image/webp` |

SVG, HTML, ICO, GIF, a polyglot, and any other signature return 415. A WebP whose first four bytes are `RIFF` but whose bytes at offset 8 are not `WEBP` returns 415.

The maximum payload is 512 KiB (524288 bytes). The limit is enforced before the server buffers the whole body. A `Content-Length` above the cap returns 413 immediately. A chunked body is counted and aborted with 413 on byte 524289. The server then parses dimensions from the image header, not by decoding the full bitmap. PNG uses IHDR. JPEG uses the SOF marker. WebP uses VP8X, or the dimension fields in VP8 or VP8L. Width and height MUST each be from 1 through 2048. A malformed header returns 400 or 415. A dimension above 2048 returns 400. The TV browser MUST NOT be asked to decompress a larger image.

The stored path is `<dataDir>/branding/<slot>.<ext>` where `<slot>` is the enum and `<ext>` is `png`, `jpg`, or `webp` from the magic bytes. No client string is concatenated into the path. The write is `open(tmp, 'wx', 0o600)` in that directory, then the bytes, then fsync, then rename over the destination. On replace, any other extension for that same slot is unlinked after the rename succeeds. `DELETE` unlinks every extension for that slot. Windows applies the restrictive ACL before the image bytes are written.

`GET /api/branding/:slot` sends:

| Header | Value |
| --- | --- |
| `Content-Type` | the verified type from the table |
| `X-Content-Type-Options` | `nosniff` |
| `Content-Security-Policy` | `default-src 'none'; sandbox` |
| `Content-Disposition` | `inline` |
| `Cache-Control` | `public, max-age=31536000, immutable` when the query `v` equals the current 8-character content hash. Otherwise `no-cache`. |

The content hash is the first 8 hex characters of the SHA-256 of the stored bytes. After a successful `PUT` or `DELETE`, the state broadcast includes the new hash or null for that slot. `/display` uses `?v=<hash>` and, when the hash is null, renders an empty corner. It does not fall back to a packaged logo.

SEC-15 covers this. SEC-15 does not gate SEC-1 through SEC-14.

## `cloudflared` integrity and the token

The pin is `cloudflared` 2026.11.2. CI downloads the official asset, hashes it, extracts it when the asset is a gzip, and hashes the single binary named `cloudflared`. Both digests MUST match this table. A mismatch fails the build. The binary that is packed, and the binary the supervisor is about to spawn, MUST match the binary column. When `THECLOCKPOKER_CLOUDFLARED` is set, that path is the binary under test, and the same digest check still runs before spawn. A single flipped bit MUST prevent spawn. On macOS, pack and sign MUST leave those bytes unchanged. `mac.signIgnore` includes the binary. Re-signing it is a failed build, because the digest moves and because Cloudflare's Team ID `68WVV388M8` would be replaced.

| Arch | Asset | Asset SHA-256 | Binary SHA-256 |
| --- | --- | --- | --- |
| `darwin-x64` | `cloudflared-darwin-amd64.tgz` | `6153d9ec629174882a3adbff2f7dc5a24b4f3bdd7ccc38eaa84fba26eb890311` | `870dc2094f98befdd993c455234562be4eee51f8fca6e2e356df4579fa7e6766` |
| `darwin-arm64` | `cloudflared-darwin-arm64.tgz` | `f6d58eeec91ad1ec5fd1f7e4a587303772929b2625be5d24068033851c36ff55` | `8654fbdc9057f3e13e95f7892f417f8643113bee1b91ee2388fd0acb05210d55` |
| `win32-x64` | `cloudflared-windows-amd64.exe` | `555b46c85582461d189cac30d14ad05480d612613801be9f110b8ce08c5b2113` | same bytes; the asset is the binary |

On macOS, before spawn, `codesign --verify --strict` MUST succeed on the binary, the signature MUST use the Hardened Runtime, and the Team ID MUST be `68WVV388M8`. The `.app` Team ID is the Developer ID team's. The check MUST fail if the app's Team ID is `68WVV388M8` or if `cloudflared`'s Team ID is the app's Team ID.

Spawn MUST use `shell: false` and an absolute path. The child environment MUST be only `TUNNEL_TOKEN`, plus `SYSTEMROOT` and `WINDIR` on Windows, plus `TMPDIR` if it was already set. The parent environment MUST NOT be passed through. The argv MUST contain `tunnel`, `--no-autoupdate`, and `run`, and `--metrics` `127.0.0.1:0` before `run`. The argv MUST NOT contain the token, the substring `--token`, or the token file's path.

`cloudflared` 2026.11.2's default metrics listener is unauthenticated and the binary contains the addresses `0.0.0.0:20241` through `0.0.0.0:20245`. `cloudflared tunnel run --help` on that pin says: `--metrics value          Listen address for metrics reporting. If no address is passed cloudflared will try to bind to [localhost:20241 localhost:20242 localhost:20243 localhost:20244 localhost:20245]. If all are unavailable, a random port will be used. Note that when running cloudflared from an virtual environment the default address binds to all interfaces, hence, it is important to isolate the host and virtualized host network stacks from each other (default: "localhost:0") [$TUNNEL_METRICS]`. The default value `localhost:0` is what selects those known ports. The supervisor MUST pass `--metrics 127.0.0.1:0` before `run`, which is not that default, so those five `0.0.0.0` addresses are not bound. A test that finds one of those five sockets bound after spawn fails.

Same-user processes can read `TUNNEL_TOKEN` from the child environment. That is not a secret from malware running as the room user. At rest, the token MUST be in `safeStorage` ciphertext when encryption is available. The app log MUST NOT contain the token on a successful start, a failed start, or a backoff restart. Child stdout and stderr pass the redactor first.

No configured token MUST result in no child process. Both HTTP listeners and both content windows still start.

Before spawn, a pid file `<dataDir>/cloudflared.pid` is checked. If that pid is still running and its image is this same binary, the supervisor terminates it. If the pid is some other `cloudflared`, the supervisor does not kill it, does not spawn, and leaves the offline badge up. On app quit the supervisor sends SIGTERM, waits two seconds, then SIGKILL. On Windows the child is placed in a Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` so a hard-killed parent does not leave the tunnel process behind. A Job Object that cannot be created MUST abort spawn rather than start an untracked child.

The child is restarted on exit with backoff 1s, 2s, 4s, doubling, capped at 60s, reset after the child has stayed up for 60s. The Controller badge text while the child is down is exactly `Remote access offline — local clock active`.

SEC-13 and the binary half of SEC-14 cover this.

## macOS signing and notarization

macOS release artifacts (`darwin-x64` and `darwin-arm64`, each its own `.dmg`) MUST be signed with a Developer ID Application certificate, with Hardened Runtime enabled, notarized with `notarytool` via `@electron/notarize`, and stapled on the `.app`. `electron-builder` 26.18.1 staples the `.app`, not the `.dmg`.

The entitlements plist is the file both `mac.entitlements` and `mac.entitlementsInherit` reference:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.cs.allow-jit</key>
  <true/>
</dict>
</plist>
```

A release build whose plist grants `disable-library-validation`, `allow-unsigned-executable-memory`, or `allow-dyld-environment-variables` fails review unless a later decision recorded the crash that required the extra key and accepted that key. The baseline has none of them.

`mac.identity` and `CSC_NAME` on a release build MUST be the bare identity `<Team Name> (<TEAMID>)`. `electron-builder` 26.18.1 prepends `Developer ID Application:` itself and rejects a name that already starts with that prefix or any other Apple certificate-type prefix. The value MUST NOT be `null`, empty, or `"-"` (ad-hoc). The `.p12` subject CN must still begin with `Developer ID Application: `; the release script strips that prefix before it sets `CSC_NAME`.

`mac.signIgnore` MUST match the packed `cloudflared` so `osx-sign` does not sign it. Notarization of an app that contains Cloudflare's signature is UNVERIFIED until the packaged release job has accepted it. A notary rejection MUST NOT be fixed by re-signing that binary.

### Credentials

The following MUST NOT be committed, MUST NOT be placed in a repository file, and MUST NOT be pasted into a doc, an issue, a pull request, or a chat:

- The Developer ID `.p12` and its private key
- The `.p12` password
- The App Store Connect API key (`.p8`), its Key ID, and its Issuer ID
- An Apple ID app-specific password, if one is ever used instead of the API key
- The tunnel token

Local release builds use the build Mac's Keychain. The signing identity is a Keychain item. The notary credential is a `notarytool` Keychain profile named `<KEYCHAIN_PROFILE>`, created from a `.p8` that stays outside the repository. The environment variable `APPLE_KEYCHAIN_PROFILE` selects that profile.

`.github/workflows/release.yml` is the release workflow. This contract does not edit that file. Each macOS pack step exports `THECLOCKPOKER_RELEASE: '1'`. That variable is what turns notarization on. The retired name is not exported and is not read. There is no fallback. The Windows pack step does not export `THECLOCKPOKER_RELEASE` and MUST NOT sign. A local directory pack unsets `THECLOCKPOKER_RELEASE`.

CI stores secrets on a protected `release` environment. The GitHub secret that holds the `.p8` bytes is named `APPLE_API_KEY_P8_B64` (base64 of the file). It MUST NOT be named `APPLE_API_KEY`. The workflow decodes it to a temporary file with mode `0600`, exports `APPLE_API_KEY_PATH` as that path, and deletes the file before the job ends. `@electron/notarize` reads a path from `APPLE_API_KEY`. The workflow sets `APPLE_API_KEY` to the same path as `APPLE_API_KEY_PATH` and never to the key body. The other secret names are `CSC_LINK` (base64 of the `.p12`), `CSC_KEY_PASSWORD`, `APPLE_API_KEY_ID`, and `APPLE_API_ISSUER`. Names are not values. Pull-request workflows MUST NOT receive these secrets. The Windows release job MUST NOT receive them.

The release script MUST exit non-zero, before `electron-builder` starts, if any of `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY_P8_B64`, `APPLE_API_KEY_ID`, or `APPLE_API_ISSUER` is unset or empty. `electron-builder` 26.18.1 only warns when notarization credentials are missing. That warning is not a gate.

An Apple ID plus app-specific password is not the CI path. The API key is the path. There is no fallback that puts an Apple ID password in the workflow file.

### Release verification

Mount the `.dmg` and run all three commands on `theClockPoker.app` inside it. Do not point `stapler` at the `.dmg`. `electron-builder` 26.18.1 does not staple the disk image.

```sh
codesign --verify --deep --strict --verbose=2 /path/inside/the/dmg/theClockPoker.app
spctl --assess --type execute --verbose /path/inside/the/dmg/theClockPoker.app
xcrun stapler validate /path/inside/the/dmg/theClockPoker.app
```

`spctl` MUST report the app as accepted. `stapler validate` MUST succeed on that `.app`. A `.dmg` that contains an unstapled `.app` fails the release. `gatekeeperAssess` inside electron-builder is not a substitute.

The same job also runs:

```sh
codesign -d --entitlements - /path/inside/the/dmg/theClockPoker.app
codesign -dv --verbose=4 /path/inside/the/dmg/theClockPoker.app
codesign --verify --strict /path/inside/the/dmg/Contents/Resources/cloudflared
codesign -dv --verbose=4 /path/inside/the/dmg/Contents/Resources/cloudflared
```

The entitlements dump shows `com.apple.security.cs.allow-jit` and does not show `disable-library-validation`, `allow-unsigned-executable-memory`, or `allow-dyld-environment-variables`, unless a later decision accepted an exception. The app's `codesign -dv` output shows the Hardened Runtime flag and the app's Developer ID Team ID. `cloudflared`'s output shows the Hardened Runtime flag and Team ID `68WVV388M8`. `better_sqlite3.node` shows the app's Developer ID Team ID. The `cloudflared` digest still matches the table in this contract.

Windows release artifacts MUST NOT be Authenticode-signed. The job checks that the `.exe` has no signature. Absence of a signature is the expected result, not a failure.

### Application icon

The release gate includes the application icon. This check is SEC-16. It gates release.

Before `electron-builder` starts, the release preflight MUST exit non-zero if any of these files is missing or untracked. Tracked means `git ls-files --error-unmatch` exits 0:

- `build/icon-source.svg`
- `build/icon.png`
- `build/icon.icns`
- `build/icon.ico`
- `public/icon-192.png`
- `public/icon-512.png`
- `public/apple-touch-icon.png`
- `docs/assets/icon-preview.png`
- the icon record read by `src/packaging/icon-gate.ts`

`.gitignore` uses `build/*` plus exceptions for the four `build/icon*` files. A directory ignore cannot be re-included. `build/cloudflared/` stays ignored.

`electron-builder` config MUST set `mac.icon` to `build/icon.icns`, `win.icon` to `build/icon.ico`, and `linux.icon` to `build/icon.png`. Omitting those keys and relying on the builder's default icon lookup fails the check.

The same preflight MUST exit non-zero when any environment variable is set whose name starts with a retired prefix. The prefix strings are built at run time from `src/packaging/retired.ts`. The source of that check does not contain the prefixes as literals. At ordinary startup the process ignores each such variable and logs one warning. The warning contains the variable name and not the value.

The preflight and `npm test` require `status` to equal `approved`. `approvedBy` is the role `maintainer`; `quote` is the approver's reply verbatim; the approver is named in `quote` or `channel`; `channel` and `approvedAt` record where and when; a prefilled option the approver clicked is not a quote. The `sha256` map contains exactly these 8 keys: `docs/assets/icon-preview.png`, `build/icon-source.svg`, `build/icon.png`, `build/icon.icns`, `build/icon.ico`, `public/icon-192.png`, `public/icon-512.png`, `public/apple-touch-icon.png`. Each value is 64 lowercase hex characters. They recompute every hash and fail on a missing or extra key, a missing file, a mismatch, or an empty `quote`, `approvedBy`, `approvedAt`, or `channel`. The check is not loosened to make a failing record pass.

`build/icon.icns` MUST begin with the four-byte magic `icns` and MUST contain representations for pixel sizes 16, 32, 64, 128, 256, 512, and 1024. `build/icon.ico` MUST have reserved field 0, type field 1, and directory entries for 16, 24, 32, 48, 64, 128, and 256, including a 256 entry. The test reads the container headers. The three PWA PNGs MUST match IHDR sizes 192, 512, and 180.

The macOS and Windows pack steps MUST capture the `electron-builder` log. If that log contains `default Electron icon is used`, the job MUST exit non-zero. A warning is not a pass.

Signing and notarization commands in this section still target `theClockPoker.app`. The icon check does not change that path.

### Published checksums

Every published release attaches a checksum file covering the `darwin-x64` `.dmg`, the `darwin-arm64` `.dmg`, and the `win32-x64` `.exe`. The line format is the output of `sha256sum`: 64 hex characters, two spaces, the artifact file name. The Windows operator compares this digest before the SmartScreen click-through. `Get-FileHash` prints uppercase hex. The compare is case-insensitive. The macOS notarization ticket is what Gatekeeper uses. The macOS digests are still published.

SEC-14 covers the digests, the three macOS commands, the entitlements dump, the Hardened Runtime flags, the Team ID split, and the unsigned Windows check. The commands run on the macOS release job. They do not run on a Linux unit-test job. A unit test still asserts the release workflow contains the three commands, the fail-hard credential check, the secret-name split, and `THECLOCKPOKER_RELEASE` on the macOS pack steps. SEC-16 covers the icon files, the tracked-path check, the record hashes, the container headers, and the `default Electron icon is used` log check. A unit test of the icon assertions, including temp directories and the `electron-builder` keys, runs on every `npm test`. The release preflight runs the same checks before pack.

## Verification matrix

The desktop slice is not accepted without SEC-1 through SEC-14. SEC-15 does not delay that gate. SEC-16 gates release: a release artifact is not accepted while SEC-16 is red. SEC-17 is the lone-`config.json` refusal. It does not delay the SEC-1 through SEC-14 gate. SEC-18 is the `clockdialog:` dialog protocol, including dialog-session hardening, the canonical map, and the no-PIN Setup error. SEC-19 is the ephemeral local port on `startDesktop()`. Neither delays the SEC-1 through SEC-14 gate. A row marked UNVERIFIED stays unverified until the check has passed on the named target.

| ID | Pass condition | Where it runs |
| --- | --- | --- |
| SEC-1 | Default argv listens on `127.0.0.1:<localPort>` and `127.0.0.1:<tunnelPort>` only. `settings` and `config.json` cannot add a listener. `--lan` or `LAN=1` is required for `0.0.0.0:<lanPort>`, and the packaged start path does not pass either. Ports 5000, 7000, 80, and 20241 refuse to listen. Tunnel listener plus `Host: 127.0.0.1:<localPort>` returns 421 and does not serve `/control` as a local window. Local listener plus `Host: clock.example` returns 421. | Unit tests. The packaged shortcut is asserted again on the packaged release job. |
| SEC-2 | Tunnel listener, public Host, no `Cf-Access-Jwt-Assertion`: 401 `access_required` on `GET /control`. The same request plus a `Cf-Access-Authenticated-User-Email` header and no JWT is still 401. The body does not contain that header value. The same missing JWT on the local listener is not 401 from this rule. | Unit tests |
| SEC-3 | Against a local JWKS stub: bad signature, `alg` `none`, `alg` `HS256`, wrong `aud`, wrong `iss`, `exp` 61 seconds in the past, and `nbf` 61 seconds in the future each return 401 `access_invalid`. An unknown `kid` causes one JWKS refetch. A second unknown `kid` inside 60 seconds does not refetch and returns 401. A cached document older than 1 hour is not used when the fetch fails. `exp` 30 seconds in the past is accepted. No case calls `scrypt`. | Unit tests |
| SEC-4 | A token signed by the stub, with the configured `iss` and `aud`, passes the Access gate on the tunnel listener for `GET /control`. The email header is not consulted. A matching email header without a token does not pass. | Unit tests |
| SEC-5 | Route matrix by listener. `POST /display/check` on the tunnel listener is 403 `tunnel_blocked` with a valid JWT, without a JWT, with the flag on, and with the flag off. With the flag off, `GET /display`, `GET /api/state`, and `GET /api/events` on the tunnel listener are 401 without a JWT. With the flag on, those three are served without a JWT and their bodies contain no PIN. `GET /display/../control` and `GET /display%2e%2e/control` do not take the exemption. `/control` and `POST /api/session` stay behind the JWT when the flag is on. Local `POST /display/check` still follows the baseline rules in the route table. Heartbeat interval is 15 seconds and the configured value is not above 30. Tunnel `GET /api/history`, `GET /api/sessions`, and `GET /api/schedules` with a valid JWT and no PIN session return `401 no_session`. The same reads with a valid JWT and a PIN session bound to a different `sub` return `401 no_session`. The same reads with a valid JWT and a matching PIN session return 200. `GET /control/history` without a PIN session embeds zero history or schedule rows. `GET /api/state` and `GET /api/events` omit full schedules and history. | Unit tests |
| SEC-6 | Tunnel-listener login sets `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age=43200`, and no `Domain`. Local login sets the same list with `SameSite=Strict` and without `Secure`. The cookie value matches `^[A-Za-z0-9_-]{43}$`. A cookie minted on one listener is rejected on the other. A tunnel cookie whose stored `sub` does not match the verified JWT `sub` is rejected. | Unit tests |
| SEC-7 | `Host: evil.example` returns 421 `bad_host` on both listeners. `Host: clock.example.` returns 421. Tunnel listener with `Host: localhost:<tunnelPort>` returns 421. A write on the tunnel listener with no Origin, with `http://clock.example`, or with `https://clock.example.evil.example` returns 403 `bad_origin`. Origin `https://clock.example` passes the Origin check. No response header name starts with `Access-Control-`. `OPTIONS` on `/api/hand` returns 404. | Unit tests |
| SEC-8 | Two verified-JWT logins on the tunnel listener with different `CF-Connecting-IP` values take different tunnel counters. `X-Forwarded-For` does not create a counter. A `CF-Connecting-IP` on a request with no verified JWT does not create a counter. The same header on the local listener does not create a tunnel counter. One hundred tunnel failures do not set `writes_locked` on the local listener. | Unit tests |
| SEC-9 | On one class, failures 1 through 7 wait 0.5s, 1s, 2s, 4s, 8s, 16s, and 30s. The 20th failure inside 15 minutes returns 423 for five minutes on that class only. The counter clears on success and when the lockout ends. The 100th failure returns 503 `writes_locked` for that class and logs the ALERT line. No HTTP route clears it. The dialog IPC clears both classes without exiting the process. A log line for a failed login contains the client key and does not contain the PIN. | Unit tests |
| SEC-10 | A tunnel-listener document response carries HSTS, `X-Frame-Options: DENY`, the exact CSP string including `manifest-src 'self'`, `nosniff`, and `Referrer-Policy: no-referrer`. A local response carries that set without HSTS. `GET /control`, `GET /setup`, and a session response carry `Cache-Control: no-store` on both listeners. | Unit tests |
| SEC-11 | Content windows set `contextIsolation`, `sandbox`, and `webSecurity` true and `nodeIntegration` false. Permission request and permission check deny. `will-attach-webview` denies. `will-navigate`, `will-redirect`, and `will-frame-navigate` deny `https://example.com`, `http://127.0.0.1:8080.evil.example`, and `http://127.0.0.1:8080@evil.example`. A popup is denied. The Controller preload has no write channel. The TV preload exports nothing. Dialogs load their allowlisted `clockdialog://app/` URL, deny navigation away from that URL, and each dialog's `setWindowOpenHandler` returns `{ action: 'deny' }` for every URL. A packaged build does not open DevTools. The packaged binary's fuses match the table in this contract. | Unit tests for the factory. Packaged release job for the packaged binary and the fuses. |
| SEC-12 | `pin:set` whose `BrowserWindow.fromWebContents(event.sender)?.id` is not the open pin dialog writes no file, including when the sender is the Controller window. A matching 4-digit non-trivial PIN produces `config.json` at mode `0600` on POSIX, and the Windows ACL is on the temp file before the hash is written. A 3-digit PIN returns `invalid_pin`. Trivial PINs `0000`, `1111`, `1234`, and `9876` return `invalid_pin`. Login still accepts an already-stored PIN and does not apply that denylist. Sessions issued before the change are rejected after it, without a process restart. `POST /api/pin`, `POST /api/tunnel`, and `POST /api/reset-writes` are not routes (404). A log capture of a PIN set and a token set contains neither value. With `safeStorage` available, `tunnel-token.bin` exists and `tunnel-token` does not, and the plaintext token is not in the blob. `getTunnelStatus` does not return the token. | Unit tests |
| SEC-13 | Spawn is `shell: false` with an absolute path. The argv contains `tunnel`, `--no-autoupdate`, and `run`, and does not contain the token or `--token`. The child environment is the minimal set plus `TUNNEL_TOKEN`. A redactor test feeds the token on the child's stdout and asserts the app log does not contain it. No token means spawn is not called, and local `GET /display` still returns 200. After spawn, `0.0.0.0:20241` through `0.0.0.0:20245` are not listening. Quit kills the child. Killing the child does not stop Fastify. The badge text is `Remote access offline — local clock active`. | Unit tests. A live connect to Cloudflare is a separate check, not this row. |
| SEC-14 | The three packed `cloudflared` binaries match the binary column in this contract, including after macOS signing. A corrupted copy is not spawned. On the `.app` inside the `.dmg`, `codesign --verify --deep --strict --verbose=2`, `spctl --assess --type execute --verbose`, and `xcrun stapler validate` exit 0. `codesign -d --entitlements -` matches the plist. `codesign -dv` shows the Hardened Runtime on the app and on `cloudflared`. `cloudflared`'s Team ID is `68WVV388M8`. The app's Team ID is the Developer ID Team ID. The Windows `.exe` has no Authenticode signature. The published checksum file lists all three artifacts. The release script exits non-zero when a required Apple variable is empty, without starting `electron-builder`. | Digest unit check in unit tests. Signing commands, entitlements, Team IDs, the unsigned Windows check, and the credential fail-hard check on the packaged release job. Nested notarization is UNVERIFIED until that job passes. |
| SEC-15 | A PNG, a JPEG, and a WebP within 512 KiB and 2048×2048 are stored under `<dataDir>/branding/<slot>.<ext>`, served with the branding header set, and the SSE state carries the new 8-character hash. An SVG or an HTML file whose `Content-Type` is `image/png` returns 415 and writes nothing. A body of 524289 bytes returns 413. `:slot` values `../x`, `top-left.png`, and `top-middle` return 400 or 404 and do not escape `<dataDir>/branding/`. `PUT` and `DELETE` without a session return 401. `PUT` and `DELETE` without Origin return 403. On the tunnel listener those writes also require a valid JWT. `DELETE` removes the file, the following GET returns 404, and `/display` renders that corner blank. | Unit tests. Not part of the SEC-1 through SEC-14 gate. |
| SEC-16 | The icon files exist and are tracked (`git ls-files --error-unmatch`): `build/icon-source.svg`, `build/icon.png` (1024×1024), `build/icon.icns`, `build/icon.ico`, `public/icon-192.png` (192×192), `public/icon-512.png` (512×512), `public/apple-touch-icon.png` (180×180), `docs/assets/icon-preview.png`, and the icon record read by `src/packaging/icon-gate.ts`. `mac.icon` is `build/icon.icns`, `win.icon` is `build/icon.ico`, and `linux.icon` is `build/icon.png`. The `.icns` magic is `icns` and the file contains sizes 16, 32, 64, 128, 256, 512, and 1024. The `.ico` header has reserved 0, type 1, and a 256 entry, plus entries for 16, 24, 32, 48, 64, and 128. PWA dimensions come from the PNG IHDR. The preflight and `npm test` require `status` to equal `approved`. `approvedBy` is the role `maintainer`; `quote` is the approver's reply verbatim; the approver is named in `quote` or `channel`; `channel` and `approvedAt` record where and when; a prefilled option the approver clicked is not a quote. They require the `sha256` map to contain exactly these 8 keys: `docs/assets/icon-preview.png`, `build/icon-source.svg`, `build/icon.png`, `build/icon.icns`, `build/icon.ico`, `public/icon-192.png`, `public/icon-512.png`, `public/apple-touch-icon.png`. Each value is 64 lowercase hex characters. They recompute every hash and fail on a missing or extra key, a missing file, a mismatch, or an empty `quote`, `approvedBy`, `approvedAt`, or `channel`. The release preflight exits non-zero, before `electron-builder`, when any of that fails, and when any environment variable starts with a retired prefix. The pack log is scanned, and a log that contains `default Electron icon is used` fails the job. The commands that verify the signature still run on `theClockPoker.app`. The check is not loosened to turn a failing record into a pass. | Unit tests on every `npm test`, and the release preflight. Release gate. Not part of the SEC-1 through SEC-14 suite. |
| SEC-17 | A one-level listing taken before `userData` is bound finds `config.json` and finds neither `theclockpoker.sqlite` nor a `clock.db` name. An entry counts whether it is a file, a symlink, or a directory. Startup refuses and creates no app file. The only allowed filesystem access to `<dataDir>` during the check is `readdir` / `readdirSync` (including `withFileTypes`). The check MUST NOT `open`, `read`, `readFile`, `stat` or `lstat` the `config.json` path. The error contains the full path and "Upgrading a CLI or trial install". Two consecutive refusals leave names, sizes, mtimes, and file bytes unchanged. On `darwin` and `win32`, `CONFIG.JSON` is the same match. On Linux that spelling is not folded and does not match. Every write of `config.json` MUST go through one writer module, today `writeConfigObject` in `src/config-file.ts`. No other module writes the `configFile()` path. Callers today: desktop `pin:set`, `tunnel:set`, `display:setPublicBypass`; CLI `savePin` (via `ensurePin` and `createApp`'s `setPin`). In the desktop process, the write MUST refuse unless `theclockpoker.sqlite` exists in `<dataDir>`. The desktop bootstrap enables this precondition before any IPC handler is registered. The CLI process MUST NOT apply it: a CLI write beside `clock.db`, with no `theclockpoker.sqlite`, MUST succeed. CLI `pin:set` behavior is unchanged. Desktop startup does not write `config.json`. | Unit tests. Not part of the SEC-1 through SEC-14 gate. |
| SEC-18 | `registerSchemesAsPrivileged` runs before ready with privileges exactly `{ standard: true, secure: true }`. The handler is on the in-memory dialog partition only. That partition name has no `persist:` prefix and the session writes nothing to disk. Before the first dialog loads, the dialog session's permission request handler denies, its permission check handler returns false, and `will-attach-webview` denies. Each dialog window's `setWindowOpenHandler` returns `{ action: 'deny' }` for every URL, including the dialog's own exact URL, another `clockdialog://app/` URL, an `https:` URL, and `about:blank`, with no allowlist. The full-URL navigation allowlist for `will-navigate` and `will-redirect` is unchanged. Lookup uses the canonical `new URL(request.url).pathname` as an exact map key. A canonical pathname that is a key returns that file. `clockdialog://app/pin.html/../reset.html` and `clockdialog://app/%2e%2e/pin.html` are map hits, not 404s. 404 with an empty body and no file read: host other than `app`, method other than GET, pathname outside the map, a canonical pathname that still contains `%` or `\`, a non-empty query, and a fragment-driven lookup. Responses send `Content-Type`, `nosniff`, and the document CSP, and the dialog meta tag stays. Dialogs load `clockdialog://app/pin.html`, `clockdialog://app/reset.html`, and `clockdialog://app/tunnel.html`. A controller page cannot load `clockdialog://app/pin.html`. A packaged run shows each of the three dialogs non-blank. From a dialog window, traversal and encoded forms serve no file outside the map, and a cross-dialog document navigation is blocked by the full-URL allowlist. With no staff PIN set, a write is still rejected and Setup shows `A staff PIN must be set.` plus a control that opens the PIN dialog, visible without a session. The open-PIN handler: a sender that is not the controller opens no window; a staff PIN that is already set opens no window; a second call leaves exactly one PIN dialog. | Unit tests of the handler, of the pure lookup function (labeled as that function, not as what the browser delivers), of the dialog-session handlers and the non-persistent partition, of `setWindowOpenHandler` returning `{ action: 'deny' }` for the dialog's own exact URL, another `clockdialog://app/` URL, an `https:` URL, and `about:blank`, and of the three open-PIN cases. Packaged end-to-end for the non-blank dialogs, the controller-page refusal, the real-boundary traversal check, and `window.open` from a dialog page leaving the `BrowserWindow` count unchanged. Not part of the SEC-1 through SEC-14 gate. |
| SEC-19 | `startDesktop({ port: 0 })` with no tunnel token binds the local listener once, reads `server.address().port`, and uses that assigned port for the controller URL, window loads, status, and the local host and origin allowlists. The reported port is not `0`. `parseDesktopPort` rejects `0`, and `THECLOCKPOKER_LOCAL_PORT=0` is refused before listen. Any programmatic `port` other than `0` is refused before listen. `port: 0` with a configured tunnel token is refused before listen and leaves no listening socket. A test that needs a free local port passes `port: 0` and does not probe. | Unit tests. Not part of the SEC-1 through SEC-14 gate. |

## Trial files in the data directory

The desktop process takes a one-level directory listing of `<dataDir>` before it binds Electron `userData` to an override path. The check matches by name in that listing. Any entry named `config.json`, `theclockpoker.sqlite`, `clock.db`, `clock.db-wal`, or `clock.db-shm` counts as present, whether it is a file, a symlink, or a directory. On `darwin` and `win32` those names are folded case-insensitively. On Linux those names are not folded. If any `clock.db` name is present, the process MUST refuse to start and MUST create no app file in `<dataDir>`. Any error other than ENOENT while listing the directory refuses startup. The only allowed filesystem access to `<dataDir>` during the check is `readdir` / `readdirSync` (including `withFileTypes`). The check MUST NOT `open`, `read`, `readFile`, `stat` or `lstat` the `config.json` path.

If the listing contains `config.json` and contains neither `theclockpoker.sqlite` nor any `clock.db` name, the process MUST refuse to start. It MUST create no app file in `<dataDir>`. It MUST NOT read that entry's contents. The error contains the full file path and the string "Upgrading a CLI or trial install". This is the same fail-closed behavior as the trial-database guard. SEC-17.

Every write of `config.json` MUST go through one writer module, today `writeConfigObject` in `src/config-file.ts`. No other module writes the `configFile()` path. Callers today: desktop `pin:set`, `tunnel:set`, `display:setPublicBypass`; CLI `savePin` (via `ensurePin` and `createApp`'s `setPin`). In the desktop process, the write MUST refuse unless `theclockpoker.sqlite` exists in `<dataDir>`. The desktop bootstrap enables this precondition before any IPC handler is registered. The CLI process MUST NOT apply it: a CLI write beside `clock.db`, with no `theclockpoker.sqlite`, MUST succeed. CLI `pin:set` behavior is unchanged. Desktop startup does not write `config.json`. If `theclockpoker.sqlite` exists and `config.json` does not, that is a normal state. The app treats it as no PIN and no tunnel config. A `config.json` next to `theclockpoker.sqlite` is this app's PIN file.

## Related rules

PIN hashing, the print queue, SSE, and the schedule are not restated here. The desktop heartbeat cap and the branding fields on the state payload are desktop additions. If a desktop rule in this file conflicts with the baseline HTTP rules on the desktop process, this file wins. If it conflicts on the CLI process, the baseline HTTP rules win, except the CLI data-directory final segment `theclockpoker-high-hand-clock` and the CLI cookie name `clock_session`.
