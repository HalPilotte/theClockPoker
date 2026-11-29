# Packaged end-to-end harness

Binding. This file is the release gate for clicking through the packaged desktop app. It does not change application source, tests, or workflows. The later implementation has to match it.

"MUST" and "MUST NOT" are that gate. A check that has not run on the named runner is UNVERIFIED until that run is green.

This contract is written against the public tree at `8847bd7` (`package.json` version `0.1.0`). The security rules stay in [the desktop and tunnel security contract](desktop-and-tunnel-security.md). Public distribution stays in [ADR 0001](../adr/0001-public-distribution.md). The operator steps are in [the public-release runbook](../runbooks/public-release.md).

Placeholders are not credentials and not machine paths. `<localPort>` is the port the harness chose. `<PIN>` and `<PIN2>` are the synthetic PINs named below. No real room data, no token, no keychain profile name, and no personal name belongs in the harness, its fixtures, its logs, or its artifacts.

## Assumptions

- The product name is `theClockPoker`. The bundle id is `com.theclockpoker.highhandclock`. Both come from `src/packaging/builder-config.ts`. The harness does not rename either.
- The shipped bugs this gate exists to catch are on `0.1.0`: Save on High Hand Setup does nothing, and Security > Set / Change Staff PIN opens a blank dialog. Unit tests, integration tests, and the dev-Electron / Xvfb smoke did not catch them. Those runs stay. They are not this gate.
- High Hand Setup is not its own `BrowserWindow`. The controller loads `http://127.0.0.1:<localPort>/control` (`src/desktop/main.ts`). The Setup link goes to `/setup` in that same window. The document title is `High Hand Setup`. The heading text is `Setup` (`public/setup.html`).
- The local listener defaults to `8080`, the tunnel listener to `8081`, and the LAN port to `8082` (`resolveDesktopPorts` in `src/desktop/ports.ts`). The packaged shortcut listens on `127.0.0.1` for the local and tunnel ports only. It does not listen on the LAN port unless `LAN=1` or `--lan` is set, and the packaged start path MUST NOT pass either ([the security contract](desktop-and-tunnel-security.md), listener isolation). A note that called the local server `8081` does not match this tree. `8081` is the tunnel listener.
- SEC-17 in that security contract is the lone-`config.json` refusal. It is not a port rule. The port-collision failure this gate has to stop flaking is the one in `test/desktop-ports.test.ts` (`resolveDesktopPorts` throws when the three ports are not distinct, before listen) together with the allocate-then-release race in `freePort()` in `scripts/packaged-smoke.mjs`. Two packaged processes, or that smoke and this harness, can lose the port between `close` and the app's `listen`.
- The staff PIN dialog collects a new PIN and a confirmation. It has no old-PIN field (`electron/dialogs/pin.html`, `pin:set` in the security contract). "Change" is a second save. "Wrong PIN" is a refused login, plus the dialog refusing a mismatch or a trivial PIN.
- `window.theclockpoker` is the preload bridge. The controller preload exposes `getTunnelStatus`, and the Setup control in the security contract that opens the PIN dialog when no staff PIN is set. That call takes no arguments and returns nothing. The display preload exposes nothing. Dialog preloads expose only that dialog's channels. The harness MUST NOT add a write channel to the controller or display preload.
- Playwright's stock `_electron.launch` prepends `--inspect=0` and waits for a stderr line `Debugger listening on ws://`. The shipped fuse `EnableNodeCliInspectArguments` is disabled, so Electron ignores `--inspect` and that line is never printed. Playwright's own launch notes say this fuse must not be false or launch times out. The decision is in [Test entry](#test-entry). The fuse stays disabled.
- There is no `docs/tickets/T-211a` file in this tree. The release-contract text this gate updates is ADR 0001's publish gate and [the public-release runbook](../runbooks/public-release.md).
- `npm test` runs `dist/test/*.test.js` only. It does not run this harness.

## Build

CI produces the unpacked app with the same `electron-builder` config the release uses, then launches that output. It MUST NOT launch `electron .`, `npm run electron`, or `npm run electron:dev`.

The config is `createBuilderConfig` (`src/packaging/builder-config.ts`), loaded by `electron-builder.js`. The harness build MUST go through `node scripts/electron-builder-run.mjs` so the icon gate and the shipped-value preflight still run. Pass `--dir-pack` so the icon gate uses its `test` phase. `--dir-pack` does not change `asar`, `asarUnpack`, `files`, `afterPack`, or the fuse flip. `afterPack` is `packaging/after-pack.cjs`, which calls `flipPackagedApp` (`src/packaging/fuses.ts`).

Shared builder facts the dir build inherits:

- `asar: true`
- `asarUnpack` includes `better-sqlite3` and `koffi`
- `publish: null`
- `directories.output` is `out`
- `files` is `package.json`, `dist/**/*`, and `electron/**/*`, with the existing exclusions. `e2e/**` is not in that list and MUST NOT be added. The harness stays out of the asar.

Before pack, the job matches the release job's install: `npm ci --ignore-scripts`, `node node_modules/electron/install.js`, `npm run build`, then `node scripts/fetch-cloudflared.mjs` for that OS and arch, into the path `cloudflaredExtraResources` reads. Set `BUILD_TARGET` and `BUILD_ARCH` so the extra resource is the same one the release pack copies. Do not start `cloudflared`.

### macOS arm64, pull-request CI

Runner `macos-15`. That label is arm64. Command:

```text
node scripts/electron-builder-run.mjs --dir-pack -- --mac --arm64 --dir
```

Environment:

- `BUILD_TARGET=darwin`
- `BUILD_ARCH=arm64`
- `CSC_IDENTITY_AUTO_DISCOVERY=false`
- `THECLOCKPOKER_RELEASE` unset. That leaves `forceCodeSigning` false, `notarize` false, and `mac.identity` omitted (`createBuilderConfig`).
- `CSC_LINK`, `CSC_KEY_PASSWORD`, `CSC_NAME`, and `APPLE_API_KEY` unset. The job sets no keychain profile variable and does not import a certificate.

`CSC_IDENTITY_AUTO_DISCOVERY=false` is what stops electron-builder from picking an identity out of the runner's keychain. The release macOS jobs do not set it, because those jobs sign. This job is not those jobs.

`hardenedRuntime: true` stays, because it is part of the shared config. A dir build with discovery off and `forceCodeSigning` false is ad-hoc signed, not Developer ID signed. After pack, `codesign -dv --verbose=4` on the `.app` MUST NOT report `Developer ID Application` or `Apple Development`. An ad-hoc signature is the expected launchable result. A missing `.app` fails the job. The job MUST NOT sign the app, MUST NOT set a real identity, and MUST NOT set `mac.identity` to null in a forked config to get a different signature. Forking the config would mean the asar and fuses are no longer the release config.

Output, for electron-builder `26.18.1` (the `electron-builder` version in `package.json`) with `directories.output` of `out` and an explicit `--arm64`:

| What | Path |
| --- | --- |
| Bundle | `out/mac-arm64/theClockPoker.app` |
| `executablePath` | `out/mac-arm64/theClockPoker.app/Contents/MacOS/theClockPoker` |
| asar | `out/mac-arm64/theClockPoker.app/Contents/Resources/app.asar` |
| Fuse read-back | the `.app` path, the same path `scripts/packaged-smoke.mjs` passes to `getCurrentFuseWire` |

The harness MUST use these paths. It MUST NOT walk `out/` looking for a binary. A builder upgrade that renames the directory fails the job on the missing path.

### Windows, unpacked

Runner `windows-latest`. Command:

```text
node scripts/electron-builder-run.mjs --dir-pack -- --win --x64 --dir
```

Environment:

- `BUILD_TARGET=win32`
- `BUILD_ARCH=x64`
- `CSC_IDENTITY_AUTO_DISCOVERY=false` (the same variable the Windows release job sets)
- `THECLOCKPOKER_RELEASE` unset
- No signing secrets. `win.signAndEditExecutable` is already false in the shared config.

`--dir` stops before NSIS. `afterPack` still flips fuses, and the asar is the asar an NSIS build would wrap. After pack, `Get-AuthenticodeSignature` on the exe MUST report `NotSigned`, the same assertion the Windows release job uses.

| What | Path |
| --- | --- |
| `executablePath` | `out/win-unpacked/theClockPoker.exe` |
| asar | `out/win-unpacked/resources/app.asar` |
| Fuse read-back | that `.exe` |

x64 is electron-builder's default Windows arch, so the directory is `win-unpacked`, not `win-x64-unpacked`.

### asar and fuses versus release

The fuse wire MUST match the release wire. The assertion is `@electron/fuses` `getCurrentFuseWire` on the fuse path above, then `fusesMatchAdr` (`src/packaging/fuses.ts`). The harness runs that in setup, before launch, on every OS. A mismatch fails the job and prints the wire. The expected wire is the security-contract table, which `fuseFlipConfig` sets:

| Fuse | Value |
| --- | --- |
| `RunAsNode` | disabled |
| `EnableNodeCliInspectArguments` | disabled |
| `EnableNodeOptionsEnvironmentVariable` | disabled |
| `OnlyLoadAppFromAsar` | enabled |
| `EnableEmbeddedAsarIntegrityValidation` | enabled |
| `EnableCookieEncryption` | enabled |
| `GrantFileProtocolExtraPrivileges` | disabled |

The executable file MUST NOT be byte-identical to a Developer ID signed release build. Signing happens after the fuse flip and changes the Mach-O. Do not hash the executable against the signed app.

`app.asar` is not signed. For one commit and one arch, the asar from this `--dir` build and the asar inside the release pack of that arch MUST have the same SHA-256. Signing and notarization do not rewrite it. A pull request does not build the release pack, so the pull-request job does not have a second asar to compare. It MUST instead assert all of:

- `app.asar` exists at the path above.
- `app.asar.unpacked/node_modules/better-sqlite3` contains a `.node` file.
- `app.asar.unpacked/node_modules/koffi` contains a file.
- `fusesMatchAdr` passed.

`release.yml` MUST hash `app.asar` from this `--dir` build and from the release pack of the same arch and fail if they differ. The Windows release pack is the NSIS exe; the hash is of the asar inside `win-unpacked`, which is the asar NSIS wraps, not of the NSIS exe itself.

The harness MUST NOT disable `OnlyLoadAppFromAsar`, MUST NOT turn `RunAsNode` on, and MUST NOT turn `EnableNodeCliInspectArguments` on to make Playwright attach. A green run that needed a different fuse wire is not a test of the shipped app.

## Test entry

Directory `e2e/packaged/`. One Playwright config, `e2e/packaged/playwright.config.ts`. Tests are `e2e/packaged/*.spec.ts`. The npm script is `test:e2e:packaged`, and it runs `playwright test` with that config. `npm test` MUST stay `node --test` on `dist/test/*.test.js`. It MUST NOT call `test:e2e:packaged`. The TypeScript build MUST NOT emit the harness into `dist/test/`.

`@playwright/test` is a devDependency the implementation adds. This contract does not add it.

Playwright settings: `workers: 1`, one Electron process per runner. Trace `on`. A per-test timeout of 120 seconds. The job timeout is in [CI wiring](#ci-wiring-contract).

### Launch

The process under test is the packaged `executablePath` from [Build](#build). No app path argument. No `.` and no `dist/src/desktop/main.js`.

Current Playwright (`_electron.launch` in `playwright-core`, and the 1.59 launch notes) prepends `--inspect=0` and `--remote-debugging-port=0`, then blocks until stderr matches `Debugger listening on ws://`. `EnableNodeCliInspectArguments: false` strips Node's `--inspect` family. The debugger line is never printed, so `_electron.launch` does not attach. Playwright also deletes `NODE_OPTIONS` and `ELECTRON_RUN_AS_NODE` from the child environment. `EnableNodeOptionsEnvironmentVariable: false` would ignore `NODE_OPTIONS` anyway. There is no environment variable that turns the fuse back on, and this contract does not add one.

**Maintainer review.** The request names `_electron.launch({ executablePath })`. That call and the shipped fuse cannot both be satisfied on current Playwright. This contract keeps the fuse. The harness MUST NOT call `_electron.launch` until a Playwright release attaches without waiting for `Debugger listening on`. When that release is the one the job installs, the harness switches to `_electron.launch({ executablePath, env, args })` and deletes the adapter below. Until then, using `_electron.launch` and flipping the fuse to make it work fails maintainer review.

The adapter, in the harness only:

1. Spawn `executablePath` with the isolation environment from [Isolation](#isolation). Do not pass `--inspect`. Do not set `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS`, or `ELECTRON_DISABLE_SANDBOX`. Do not pass `--no-sandbox`. This job is macOS and Windows, not the Linux Xvfb smoke.
2. Pass `--remote-debugging-port=0`. That switch is Chromium's, not the Node inspect fuse. Read stderr for `DevTools listening on ws://…`.
3. Connect Playwright with `chromium.connectOverCDP` to that endpoint. Drive every `BrowserWindow` as a Playwright page, including a modal that opens later.
4. Tee stdout and stderr to the main log in [Artifacts](#artifacts). The adapter owns the pipes. A library that swallows them is not acceptable.

`--disable-gpu` MAY be passed only if a runner cannot paint without it. If it is passed, it is recorded in the job log. It is not a fuse change.

**Binding.** A normal launch, with no debugging flag, prints no `DevTools listening` line and opens no DevTools listener. The suite runs that launch once per OS. It fails if stderr matches `DevTools listening`, or if the process listens on any port other than `<localPort>` and `<tunnelPort>`. The launch that Playwright attaches to passes only `--remote-debugging-port=0`. It MUST NOT pass a fixed port, including `9222`.

The Security menu is not in the DOM. The controller preload MUST NOT grow a channel whose purpose is to let the harness open dialogs. The Setup control in the security contract, which opens the PIN dialog when no staff PIN is set, is the product control. The harness opens a menu item by its existing label, from outside the page:

| Menu | Item label, from `securityMenu()` and `ShellModel.menu()` in `src/desktop/layout.ts` |
| --- | --- |
| Security | `Set / Change Staff PIN` |
| Security | `Reset Write Lock` |
| Security | `Tunnel Setup` |
| Display | `Toggle TV Fullscreen` |

On macOS the menu bar process name is `theClockPoker`. On Windows the same labels are the window menu. The harness uses the OS accessibility API (System Events on macOS, UI Automation on Windows) to click the item. If a runner denies that permission, the Security flow fails. A skipped Security flow is a failure, never a pass. That includes `test.skip`, `test.fixme`, and any conditional return that does not open `Set / Change Staff PIN`. The implementation MUST NOT work around the denial by enabling `EnableNodeCliInspectArguments`, by adding an eval hook, or by adding an environment variable that runs main-process code. Maintainer review does not turn a skip into a pass.

`Open/Move TV Display` stays disabled when the runner has one display. The sweep does not have to move the TV.

## Isolation

Each test gets its own data directory and its own three ports. Tests do not share them.

### Data directory

Create the directory with `fs.mkdtempSync` under `os.tmpdir()`, prefix `theclockpoker-e2e-`, then `chmodSync(dir, 0o700)`. On Windows, `chmod` is not a DACL. The harness MUST also set the directory DACL to the runner's current user only, inheritance off, and MUST NOT grant `Everyone` or `Users`. Tear it down with a recursive remove in a `finally`, including when the test fails. Do not upload the directory.

Point the packaged app at it with `THECLOCKPOKER_DATA_DIR` set to that directory.

That is the existing mechanism. `resolveDesktopDataDir` in `src/desktop/data-dir.ts` returns `env.THECLOCKPOKER_DATA_DIR` when it is non-empty, before the platform default. `bindDesktopUserData` then calls `app.setName('theClockPoker')` and `app.setPath('userData', dataDir)`. The SQLite file is `join(dataDir, 'theclockpoker.sqlite')` (`desktopDatabasePath` in `src/desktop/database.ts`). `scripts/packaged-smoke.mjs` already launches the packaged app this way.

Chromium's `--user-data-dir` is not the mechanism. Nothing in `resolveDesktopDataDir` reads it. `setPath('userData', …)` overwrites Electron's user-data path after startup, so the flag would not choose the SQLite directory.

The three fuses that look related do not block this variable. `EnableNodeOptionsEnvironmentVariable` disables `NODE_OPTIONS` only. `RunAsNode` disables `ELECTRON_RUN_AS_NODE`. `EnableNodeCliInspectArguments` disables Node's inspect flags. Application code inside the asar still reads `process.env.THECLOCKPOKER_DATA_DIR`.

**Maintainer review.** `THECLOCKPOKER_DATA_DIR` already redirects a production install. Anyone who can set the environment of an installed app can already point it at another folder. The harness reuses that variable. It does not add a second one, does not read `NODE_OPTIONS`, and does not set `ELECTRON_RUN_AS_NODE`. A hostile environment cannot do more through this harness than it can already do through the shipped app. Do not "fix" that by disabling a fuse.

**Binding.** The default data directory, the one used when `THECLOCKPOKER_DATA_DIR` is unset, MUST NOT change during the run. On macOS that directory is `~/Library/Application Support/theClockPoker`. On Windows it is `%LOCALAPPDATA%\theClockPoker`. Before the first launch and after the last teardown, the harness records it without reading file bytes. It is either absent both times, or the directory mtime is the same and the sorted listing is the same. The listing is each entry's name and that entry's mtime. A created, renamed, or rewritten entry fails the run.

The directory MUST exist and be listable before launch. `assertNoTrialFiles` refuses startup when it cannot list the directory, when any `clock.db`, `clock.db-wal`, or `clock.db-shm` name is present, and when `config.json` is present without `theclockpoker.sqlite` (SEC-17). An empty directory is accepted. The harness MUST NOT leave a `config.json` in the temp dir unless `theclockpoker.sqlite` is already beside it.

The test MUST NOT use the default data directory (`~/Library/Application Support/theClockPoker` on macOS, `%LOCALAPPDATA%\theClockPoker` on Windows).

### Ports

Do not use `8080`, `8081`, or `8082`. Those are the production defaults, and they are the ports a parallel smoke collides with.

For each launch, bind three sockets on `127.0.0.1` port `0`, read the ports, close the sockets, and pass them as `THECLOCKPOKER_LOCAL_PORT`, `THECLOCKPOKER_TUNNEL_PORT`, and `THECLOCKPOKER_LAN_PORT`. The three MUST differ. Each MUST be an integer from 1024 through 65535 and MUST NOT be `5000`, `7000`, or `20241` through `20245` (`parseDesktopPort`). Hold the sockets until immediately before spawn so the gap is only the spawn itself. `workers: 1` means this job has one app at a time.

If the child exits before listen, or stderr contains `EADDRINUSE`, or the process prints the distinct-port error from `resolveDesktopPorts`, allocate a new triple and spawn once more. A second failure fails the test. Do not retry on any other error.

The packaged app cannot bind port `0` through `parseDesktopPort`. `parseDesktopPort` rejects it. The harness chooses the ports. Programmatic `port: 0` on `startDesktop()` is the ephemeral-local-port rule in [the security contract](desktop-and-tunnel-security.md). This harness does not use it.

Unset `LAN`. Do not pass `--lan`. On first launch the harness asserts that `<lanPort>` is not accepting connections. The local and tunnel ports do listen, on `127.0.0.1` only. "No tunnel" means no token and no `cloudflared` child. It does not mean the tunnel port stays closed. The app always binds it (`createDesktopServers` in `src/server.ts`).

No test opens a socket except to `127.0.0.1` on the local port, and except the DevTools endpoint on `127.0.0.1`. A request to any other host fails the test. No tunnel token is written. No `cloudflared` descendant is acceptable. The scan is the one `firstRunSmokeProblems` already uses: a descendant command that contains `cloudflared` fails the test.

## Fixtures

Two starts. Both are synthetic.

1. **Fresh first launch.** The temp dir is empty. The test drives the UI. The app creates `theclockpoker.sqlite`. Startup does not write `config.json`. The test does not copy a database in.
2. **Optional pre-seeded database.** A file under `e2e/packaged/fixtures/` is copied into the temp dir as `theclockpoker.sqlite` before launch, mode `0600`. The copy is the only database file. The fixture MUST already contain a `schema_migrations` row for `001_init.sql` and no other migration name. Any other name makes `openDesktopDatabase` refuse the file and write nothing. The fixture MUST NOT contain `config.json`, `clock.db`, a tunnel token, a hostname, a team domain, an audience, or a PIN hash. PIN is set through the dialog, not through the fixture. Session rows use the name `Synthetic Session` and no other room name.

The fresh-launch flow is the one the release gate requires. The pre-seeded file is for a later test that needs a database without clicking Setup. It is not a substitute for the Save flow.

## Selector contract

`0.1.0` has no `data-testid`. The two bug tests in [Bug regression rule](#bug-regression-rule) MUST be able to go red on a pack of that tree, so they use the selectors that already exist. The rest of the suite uses `data-testid`. The implementation MUST add the attributes below. It MUST NOT change the visible strings those existing selectors use, except to fix a bug this contract names.

Existing selectors are the red-on-`0.1.0` anchors. `data-testid` is what the app MUST expose for the ongoing suite. One control can carry both.

### Controller window

`BrowserWindow` title `High Hand Control`. URL path `/control`.

| Anchor | Existing on `0.1.0` | `data-testid` the app MUST add |
| --- | --- | --- |
| Page root | `main.control-fit` | `control-root` |
| Setup link | `a[href="/setup"]` named `Setup` | `control-setup` |
| History link | `a[href="/control/history"]` named `History` | `control-history` |
| PIN field | `#pin` | `control-pin` |
| Unlock | button named `Unlock` | `control-unlock` |
| PIN error | `#pin-error` | `control-pin-error` |
| Rank key | button named the rank, one of `2` `3` `4` `5` `6` `7` `8` `9` `T` `J` `Q` `K` `A` | `control-rank-<rank>` |
| Table | `#table` | `control-table` |
| Confirm | `#confirm` | `control-confirm` |
| On the TV line | `#live-now` | `control-live` |

There is no `h1` on this page. The content check is `control-root` visible, and either the text `Enter the staff PIN to use this phone.` or the text `Hand`.

### High Hand Setup

Same controller window, navigated to `/setup`. Document title `High Hand Setup`.

| Anchor | Existing on `0.1.0` | `data-testid` the app MUST add |
| --- | --- | --- |
| Heading | `h1` named `Setup` | `setup-heading` |
| Name | `#name` | `setup-name` |
| Start | `#start` | `setup-start` |
| End | `#end` | `setup-end` |
| Interval | `#interval` | `setup-interval` |
| Payout | `#payout` | `setup-payout` |
| Save | button named `Save session` | `setup-save` |
| Cancel edit | `#cancel` | `setup-cancel` |
| Error | `#error` | `setup-error` |
| List | `#list` | `setup-list` |
| A session card | `h2` whose text is the session name | `setup-session` |
| Edit on that card | button named `Edit` inside the card | `setup-edit` |

### History

Same controller window, path `/control/history`. Document title `High Hand History`.

| Anchor | Existing on `0.1.0` | `data-testid` the app MUST add |
| --- | --- | --- |
| Heading | `h1` named `Today's high hands` | `history-heading` |

### Display window

`BrowserWindow` title `High Hand Display`. URL path `/display`.

| Anchor | Existing on `0.1.0` | `data-testid` the app MUST add |
| --- | --- | --- |
| Session name | `#session-name` | `display-session` |
| Hand | `#hand` | `display-hand` |
| Table | `#table` | `display-table` |
| Sound prompt | button named `Tap to enable sound` | `display-sound-unlock` |

Footer labels `Countdown`, `Table`, and `Payout` are the first-launch content when no session exists, along with the text `No high hand scheduled` (`src/clock.ts`).

### Set / Change Staff PIN dialog

`BrowserWindow`, title `Set / Change Staff PIN`. The forward load is `clockdialog://app/pin.html` in [the security contract](desktop-and-tunnel-security.md). The 0.1.0 build calls `loadFile` on `electron/dialogs/pin.html` and the dialog is blank. `show` stays false until `ready-to-show`.

The same window shape applies to Set / Change Staff PIN, Reset Write Lock, and Tunnel Setup, on every platform. Each is a titled window with the native close button. `parent` is the controller, for z-order. `modal` is false. The window is not a sheet and it is not app-modal. `resizable` is false. `useContentSize` is true. The content size is large enough that [Dialog lifecycle](#dialog-lifecycle) (b) holds at the default font. The content size is not a fixed 440 by 360. Each dialog is single-instance: opening it again focuses the existing window. Closing the controller closes any open dialog. The navigation rules, the `window.open` deny-all, the preload split, and the sender-id check are unchanged.

| Anchor | Existing on `0.1.0` | `data-testid` the app MUST add |
| --- | --- | --- |
| Heading | `h1` named `Set / Change Staff PIN` | `pin-heading` |
| New PIN | `#entry`, label `New PIN` | `pin-entry` |
| Confirm PIN | `#confirm`, label `Confirm PIN` | `pin-confirm` |
| Save | button named `Save PIN` | `pin-save` |
| Cancel | button named `Cancel` | `pin-cancel` |
| Close | button named `Close`, shown after a successful save | `pin-close` |
| Note | `#note` | `pin-note` |

There is no old-PIN input. A test that waits for one does not match the product.

The dialog stylesheet link is `../../public/theme.css`. The pack copies `public/` to `dist/public` (`scripts/copy-static.mjs`) and packs `dist/**` plus `electron/**`. That relative URL is `<asar>/public/theme.css`, which is not a packed path. The implementation MUST point `pin.html`, `reset.html`, and `tunnel.html` at stylesheets and scripts that exist inside the asar. A failed load of `theme.css` or `dialog.css` is a failure signal, not an allowlist entry. This is required for the suite to go green. It is also the first place to look for the blank dialog. The regression test does not assume this is the only cause. The confirmed cause was the asar `file://` restriction.

### Reset Write Lock modal

| Anchor | Existing on `0.1.0` | `data-testid` the app MUST add |
| --- | --- | --- |
| Heading | `h1` named `Reset Write Lock` | `reset-heading` |
| Clear | `#reset`, button named `Clear the write lock` | `reset-clear` |
| Cancel | button named `Cancel` | `reset-cancel` |
| Close | button named `Close`, shown after a successful save | `reset-close` |
| Note | `#note` | `reset-note` |

### Tunnel Setup modal

The sweep opens this modal and checks that it rendered. It does not save a token, a team domain, or an audience.

| Anchor | Existing on `0.1.0` | `data-testid` the app MUST add |
| --- | --- | --- |
| Heading | `h1` named `Tunnel Setup` | `tunnel-heading` |
| Token | `#token` | `tunnel-token` |
| Team domain | `#team` | `tunnel-team` |
| Audience | `#audience` | `tunnel-audience` |
| Save | button named `Save` | `tunnel-save` |
| Cancel | button named `Cancel` | `tunnel-cancel` |
| Close | button named `Close`, shown after a successful save | `tunnel-close` |
| Note | `#note` | `tunnel-note` |

The keep-awake warning is a native message box (`dialog.showMessageBox` in `src/desktop/main.ts`), not one of these windows. Its text is not a tunnel error. If it appears, dismiss it. It is not a blank-window failure. A message box whose text matches `/tunnel/i` fails the test, which is the rule `firstRunSmokeProblems` already applies.

## Required flows

Synthetic values, and no others:

- `<PIN>` is `1357`. `<PIN2>` is `2468`. Both are 4 digits, not all identical, and not a consecutive run, so `pinSetAllowed` accepts them. `1234` is the trivial value the dialog MUST refuse.
- Session name `Synthetic Session`, start `00:00`, end `23:59`, interval `60`, payout `10`, edited payout `11`. End is later than start on the same day, which `validateSessionFields` requires.
- Hand ranks `A` `K` `Q` `J` `T`, table `12`.

### First launch

Empty temp dir. No token. After the windows exist:

- The controller shows real content (selector contract).
- The display shows real content, including `No high hand scheduled` or `Tap to enable sound`.
- The log contains `controller window open` and `tv window open`.
- `theclockpoker.sqlite` exists in the temp dir. `config.json` does not, until a later flow sets a PIN.
- No `cloudflared` descendant. `<lanPort>` is not listening.
- The offline badge text `Remote access offline — local clock active` is allowed.

### High Hand Setup

From the controller, open Setup. The heading `Setup` is visible. The list is empty.

Create: fill the five fields with the synthetic session, click `Save session`. The list shows `Synthetic Session` and `$10`. `#error` is empty.

Edit: click `Edit` on that card, set payout to `11`, click `Save session`. The list shows `$11`.

Quit by closing the controller window. That is the app's quit path (`controller.on('closed')` calls `app.quit()`). Wait until the process exit code is `0` or `null`. Relaunch against the same temp dir and a new port triple. Open Setup again. The list shows `Synthetic Session` and `$11`.

On `0.1.0` this flow is red: Save does not leave the session in the list, or the session is gone after relaunch.

### Security

Open `Set / Change Staff PIN`. The heading and both password fields are visible, and the screenshot check passes. On `0.1.0` this is red because the dialog is blank.

Set: open the dialog, type `<PIN>` in both fields, click `Save PIN`. `#note` is `PIN saved. Sign in again on the Controller.` Close it as in [Dialog lifecycle](#dialog-lifecycle) (a) before the next step.

Change: open the dialog again, type `<PIN2>` in both fields, save. The same note is shown. This is the change. There is no old-PIN field to fill. Close it as in (a) before the next step.

Wrong PIN, dialog: open the dialog again, type `<PIN2>` and `2469`, save. `#note` is `Those entries do not match.` Dismiss it as in (c) before the next step. Login with `<PIN2>` still works afterward.

Wrong PIN, trivial: open the dialog again, type `1234` in both fields, save. `#note` is `Use 4 to 12 digits that are not all the same or a straight run.` Dismiss it as in (c) before the login step.

Wrong PIN, login: on the controller, type `<PIN>` and Unlock. `#pin-error` is `Wrong PIN.` The hand UI stays hidden. Then type `<PIN2>` and Unlock. The hand UI is shown.

Do not type either PIN into a channel other than those fields. The fields are `type="password"`. Take screenshots after the dialog script clears the fields (it clears them on submit). Set, Change, and each Wrong-PIN step open the dialog at the start of that step.

### Dialog lifecycle

This applies to Set / Change Staff PIN, Reset Write Lock, and Tunnel Setup. The packaged E2E MUST run it on both `macos-15` and `windows-latest`.

The success note after a successful save is `PIN saved. Sign in again on the Controller.` on the PIN dialog, `Write lock cleared.` on Reset Write Lock, and `Saved.` on Tunnel Setup when the reload left the note empty. When the tunnel reload set a status, that status is `Token is set.` or `Token is not set.`

The longest message rendered in `#note` for the second in-bounds check is `Use 4 to 12 digits that are not all the same or a straight run.` on the PIN dialog, `This window cannot clear the write lock.` on Reset Write Lock, and `OS encryption is unavailable, so the tunnel token is stored in a plaintext file (mode 0600).` on Tunnel Setup.

(a) Close after success. After a successful save, the success note is shown and a button labelled `Close` is visible and focused. Clicking `Close`, or pressing Enter or Esc on it, destroys the dialog window within 2 s. After that, the controller window is focused and accepts input: typing in the controller PIN field and clicking Unlock works. The Set, Change, and Wrong-PIN steps reopen the dialog for each step.

(b) In bounds. At the default content size and the default font, the heading, every input, `#note`, the primary button, and `Cancel` have `getBoundingClientRect` fully inside 0..innerWidth by 0..innerHeight, and `document.documentElement.scrollHeight` is less than or equal to `innerHeight`. Run this before submit, and again with the longest message the dialog can show rendered in `#note`.

(c) Dismiss without saving. A `Cancel` button, the Esc key, and the native close button each close the dialog within 2 s with no state change. PIN login with the previous PIN still works. The write lock is still held. The tunnel config and the token file are unchanged: byte-compare them, or they are absent as they were before the dialog opened. The native close button is required. It follows the same rule as `Cancel`.

(d) Each of (a), (b), and (c) is red against a pack of `2f52ccb`. The names are in [Bug regression rule](#bug-regression-rule), next to `bug-pin-modal-blank`.

### Every window and modal

Open each of these in one launch and apply [blank detection](#blank-detection) to each:

- Controller at `/control`
- Display at `/display`
- Setup at `/setup`
- History at `/control/history`
- Set / Change Staff PIN
- Reset Write Lock
- Tunnel Setup

Each MUST show its heading from the selector contract, and its inputs or primary button MUST be visible. History's heading is enough. Reset's heading and `Clear the write lock` are enough. Set / Change Staff PIN, Reset Write Lock, and Tunnel Setup each MUST show `Cancel`. The sweep does not have to clear the lock or save a tunnel.

### Controller round trip

This uses a Playwright Chromium browser, not the Electron controller window. The URL is `http://127.0.0.1:<localPort>/control`. Not `localhost`. Not the tunnel port.

The desktop session cookie is `sid` (`src/server.ts`). The CLI cookie name `clock_session` is the wrong name here. The test uses the form and does not need to read the cookie.

Preconditions, built through the UI in this launch: PIN is `<PIN2>`, and `Synthetic Session` covers the whole day so `setHand` does not return `No active high hand period`.

In the browser, Unlock with `<PIN2>`, tap ranks `A` `K` `Q` `J` `T`, set table `12`, click Confirm. The Electron display window's hand shows those five ranks, and its table shows `12`.

Abort any browser request whose host is not `127.0.0.1`. A 401 from `POST /api/login` during the wrong-PIN step is expected. Any other failed document, script, stylesheet, font, image, or manifest request fails the test.

### Blank detection

A window or modal is blank when any of these is true. All five run.

1. The required heading is not visible within 5 seconds of `domcontentloaded`. Visible means attached, not `hidden`, and a bounding box with both width and height greater than 0. A dialog that stays on `show: false` fails here.
2. A required input or primary button from the selector contract is not visible the same way.
3. `document.body.innerText.trim()` is empty.
4. A PNG screenshot, with each channel quantized to 16 levels, has fewer than 8 distinct colours. A flat frame has one colour. A heading plus an input does not.
5. The same PNG has a luminance standard deviation below `4.0`. Luminance is `0.2126 R + 0.7152 G + 0.0722 B` on every pixel. Population standard deviation. A flat white, flat black, or flat theme-color frame fails. A frame that has drawn a heading and an input does not.

The decoder lives in the harness. A devDependency that decodes PNG is allowed. A production dependency is not.

## Failure signals

The test fails on any of the following. An allowlisted message does not fail.

- A renderer `console` message whose type is `error`.
- A Playwright `pageerror`.
- A `securitypolicyviolation`, or a console message containing `Content Security Policy` or `Refused to`. The document policy is the one string in the security contract (`DOCUMENT_CSP` in `src/desktop/tunnel-policy.ts`). Dialog HTML carries that same policy as a meta tag. The harness installs a `securitypolicyviolation` listener with `Page.addScriptToEvaluateOnNewDocument` and again with `Runtime.evaluate` on documents that already loaded. The suite MUST NOT loosen CSP to go green.
- A preload failure. After the document has loaded: the controller's `window.theclockpoker.getTunnelStatus` is a function; the display's `window.theclockpoker` is `undefined`; the PIN dialog's `window.theclockpoker['pin:set']` is a function; Reset's `pin:reset` is a function; Tunnel's `getSettings` is a function. A dialog that is blank fails blank detection first. A loaded dialog missing its function is a preload failure.
- `requestfailed`, or an HTTP status of 400 or higher, for a document, script, stylesheet, font, image, or manifest the app loaded. The expected wrong-PIN `POST /api/login` 401 is not in this set. Any other `/api/` status of 400 or higher fails the test.
- An unhandled rejection or an uncaught exception in the main process. The harness writes the child stdout and stderr to the main log and scans it at teardown and on failure. A line fails the test when it matches any of these and is not allowlisted: `Uncaught Exception`, `UnhandledPromiseRejection`, `unhandledRejection`, `FATAL ERROR`, `renderer process crashed`, a line the app prints with `console.error` on the startup refusal path (`Refusing to start`, `Failed to start`), or any line containing `cloudflared`. Chromium noise that matches none of these does not fail the test. Do not treat every stderr line as a failure, or the suite cannot go green.
- A blank window, by the check above.
- A crash, a `page` `crash` event, or a process exit code other than `0` or `null` after the harness closed the controller to quit. An exit during the test fails. `null` is accepted only after that requested quit, which is the same acceptance `scripts/packaged-smoke.mjs` uses for a signal after a clean stop.

### Allowlist

`e2e/packaged/allowlist.json` ships as `[]`. Each entry is an object:

```json
{ "source": "console", "pattern": "^exact text$", "reason": "why this is benign" }
```

`source` is one of `console`, `pageerror`, `csp`, `requestfailed`, `main-stderr`. `pattern` is a regular expression that matches the whole message: it starts with `^` and ends with `$`. A file that contains anything else fails the suite, so a broad pattern cannot land by accident.

The list starts empty. Adding an entry needs maintainer review in the pull request that adds it. The reason says what emits the line and why it is not a product bug. Do not allowlist a stylesheet 404, a CSP violation, a preload failure, or `cloudflared`.

## Artifacts

On failure and on success, the job uploads:

- One PNG per window and modal the test opened, named by the document title.
- The Playwright trace.
- The main log (stdout and stderr of the packaged process).

Write them under `e2e/packaged/artifacts/`. Upload that directory with `actions/upload-artifact`, `if: always()`, artifact name `e2e-packaged-<runner>`. Do not upload the temp data directory, `config.json`, or `theclockpoker.sqlite`. Screenshots are taken after PIN fields are cleared.

The `THECLOCKPOKER_E2E_RELEASE_REVIEW` screenshot mode is defined in [the Windows release review contract](windows-release-review.md) and is off for the PR matrix.

## Bug regression rule

Each user-found bug gets a test under `e2e/packaged/` that is red on a pack of shipped `0.1.0` and green on the fix. The red run uses the existing selectors, so it fails because of the bug, not because a new `data-testid` is absent. The implementation records that red run (command, pack path, failing assertion) in the pull request that fixes the bug.

The current tests:

| Test name | Bug on `0.1.0` | Red when | Green when |
| --- | --- | --- | --- |
| `bug-save-session` | Save in High Hand Setup does nothing | After Save, `#list` does not show `Synthetic Session`, or it is gone after quit and relaunch | The edit to payout `11` is still in the list after relaunch |
| `bug-pin-modal-blank` | Security > Set / Change Staff PIN opens a blank dialog | The heading `Set / Change Staff PIN` is not visible, or the screenshot check says the dialog is blank | The heading, `#entry`, and `#confirm` are visible, and the screenshot check passes |
| `bug-dialog-close-after-success` | After a successful save the dialog stays open. A pack of `2f52ccb` has no `Close` button, and the PIN success path never closes the window | The success note is missing, `Close` is missing or not focused, or the dialog window is still open 2 s after `Close`, Enter, or Esc | The success note is shown, `Close` is visible and focused, and `Close`, Enter, or Esc destroys the window within 2 s. The controller then accepts the PIN field and Unlock |
| `bug-dialog-in-bounds` | The PIN dialog content overflows at a fixed 440 by 360 on a pack of `2f52ccb` | Before submit, or with the longest note shown, a required box falls outside 0..innerWidth by 0..innerHeight, or `scrollHeight` is greater than `innerHeight` | Both in-bounds checks pass on PIN, Reset, and Tunnel at the default content size |
| `bug-dialog-dismiss` | A pack of `2f52ccb` has no `Cancel`, and the native close button and Esc do not dismiss without saving | `Cancel`, Esc, or the native close button leaves the window up past 2 s, or the PIN, the write lock, or the tunnel config or token file changes | `Cancel`, Esc, and the native close button each close the dialog within 2 s and leave that state unchanged |

A later bug follows the same rule. The test name starts with `bug-`.

## CI wiring contract

The job is defined once, in the reusable workflow `.github/workflows/e2e-packaged.yml`. `ci.yml` and `release.yml` call that file. Do not copy the steps into a second file.

```yaml
name: e2e-packaged
on:
  workflow_call:
    inputs:
      full:
        type: boolean
        default: false
  workflow_dispatch:
permissions:
  contents: read
jobs:
  e2e-packaged:
    name: e2e-packaged (${{ matrix.runner }})
    runs-on: ${{ matrix.runner }}
    timeout-minutes: 45
    strategy:
      fail-fast: false
      matrix:
        runner: [macos-15, windows-latest]
```

The reusable workflow's own triggers are `workflow_call` and `workflow_dispatch`. It does not declare `pull_request` or `push`. Those events stay on `ci.yml`, which already has them. The matrix job `name` stays `e2e-packaged (${{ matrix.runner }})`. Do not add a second matrix dimension. Do not rename that job. Do not replace `macos-15` with `macos-latest`. Do not replace the matrix value `windows-latest` with a dated runner label. macOS runner labels are pinned to a version and never `-latest` in every workflow in this repository, including `e2e-packaged.yml`, `ci.yml` and `release.yml`, and a label change in this matrix requires a contract amendment before the ruleset is changed.

`ci.yml` calls the reusable workflow from a job whose id is exactly `e2e`:

```yaml
e2e:
  uses: ./.github/workflows/e2e-packaged.yml
```

GitHub names a called job `<caller job id> / <called job name>`. The required status-check names are therefore exactly `e2e / e2e-packaged (macos-15)` and `e2e / e2e-packaged (windows-latest)`. A direct `workflow_dispatch` of the reusable file has no caller, so its checks omit the `e2e /` prefix. The ruleset uses the prefixed names, which are the ones `ci.yml` reports.

`release.yml` calls the same reusable workflow from a job whose id is also `e2e`, with `full: true`. The `checksums` job `needs` that caller, together with the pack jobs. `needs` cannot name a job that lives in another workflow file, so `checksums` needs the caller in `release.yml`, not the matrix job inside the reusable file. A green `checksums` includes a green packaged click-through. Both matrix legs run on every `release.yml` dispatch, including `targets: win` and `targets: mac`.

The reusable workflow declares `permissions: contents: read` and no secrets. Callers MUST NOT set `secrets: inherit`. The `release.yml` caller has no `environment` key, so it does not attach the `release` environment and does not receive the signing secrets. That caller builds the unsigned `--dir` pack in [Build](#build). The signed macOS jobs stay as they are.

`release.yml` today does not create a GitHub Release. Any job that creates a draft, now or later, MUST `needs` the `e2e` caller in that same file and MUST run only when `needs.e2e.result == 'success'`. A skipped or failed result does not create a draft.

There is no `paths` filter and no `paths-ignore` filter on `ci.yml`'s `e2e` caller, on `release.yml`'s `e2e` caller, or on the reusable workflow. A filter that skips the caller leaves the required check pending, and a pending required check blocks every docs-only pull request. The caller always runs. The docs-only no-op stays inside the reusable job.

A pull request or push is docs-only when `git diff --name-only` of the change is non-empty and every path matches `^docs/`. Compare `origin/<base>...HEAD` on `pull_request` (fetch the base first). Compare `github.event.before` to `github.sha` on `push`. If `before` is all zeros, it is not docs-only. An empty diff is not docs-only. `workflow_dispatch` is never docs-only. `workflow_call` with `full: true` is never docs-only.

On a docs-only run, a step inside the reusable job sets an output and every later step is conditional on that output. The called job's conclusion is success. It does not build and does not launch. Later steps are skipped inside a successful job. The job itself is not skipped. A skipped job is not this no-op. The `e2e` caller succeeds with it, so the prefixed checks are success.

Do not copy the `macos` job's draft skip onto `e2e`. A draft that is not docs-only runs the suite. A draft that is docs-only takes the success no-op.

Concurrency, on the reusable job, one group per runner and ref, `cancel-in-progress: true`:

```text
e2e-packaged-${{ matrix.runner }}-${{ github.event.pull_request.number || github.ref }}
```

No `environment` key on the reusable workflow or on either caller. No `pull_request_target`.

Every `uses:` of an action is a full commit SHA, with the `v4` tag in a trailing comment. That means `actions/checkout`, `actions/setup-node`, and `actions/upload-artifact`. Do not float `@v4` in the reusable workflow. The existing `ci.yml` and `release.yml` use tags. This contract does not retarget those lines. The reusable workflow does not copy the tags. The `uses:` that points at `.github/workflows/e2e-packaged.yml` is a local path, not an action SHA.

The dev-Electron commands (`electron .`, `npm run electron`, `npm run smoke:electron`) and the Xvfb smoke (`scripts/pack-dir.mjs` running `xvfb-run` on `scripts/packaged-smoke.mjs`) are not this gate. They MAY stay as the listener and SQLite smoke. A release whose only window evidence is that smoke is not releasable.

## Ruleset rollout

The check has to exist and be green before anyone marks it required. Marking it required first would leave it pending and block every pull request.

1. The implementation pull request adds the reusable workflow and the `ci.yml` caller whose id is `e2e`. The check names are exactly `e2e / e2e-packaged (macos-15)` and `e2e / e2e-packaged (windows-latest)`.
2. Those two checks run green on `main` at least once. The run MUST be a real packaged click-through from `ci.yml`, so the names above are the ones that went green. A docs-only success no-op does not count. A direct `workflow_dispatch` of the reusable file does not count, because that run omits the `e2e /` prefix.
3. After that green run, and not before, the maintainer adds those two names to the `main` branch ruleset's required status checks, next to `test` and `macos`.
4. Until step 3, the maintainer enforces the gate by hand: a non-docs pull request is not approved while either check is missing or red.

The docs-only no-op stays inside the reusable job, not on the caller's trigger, so that after step 3 a docs-only pull request still reports both prefixed checks as success. A trigger-level path filter would leave them pending, and the ruleset would block the pull request.

## Out of scope

The maintainer's review of the exact signed and notarized macOS artifact, and of the unsigned Windows exe from the draft, is a separate manual gate. The automated job builds an ad-hoc macOS dir and an unpacked Windows dir. It does not notarize, and it does not replace that review. The maintainer clicks the same flows on those draft artifacts and keeps the screenshots with the review. The runbook requires the screenshots before anyone publishes.

Also out of scope: Linux packs, auto-update, Windows code signing, a LAN listener, and a tunnel connect to Cloudflare.
