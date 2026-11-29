# ADR 0001: Public distribution

- Status: Accepted.
- Date: 2026-11-29.
- Supersedes: Replaces the pre-public design records; this repository starts from a single snapshot commit.

## Context

The project's earlier private repository can't be published, because its history contains personal data and third-party material not licensed for publication, and GitHub pull-request refs can't be purged. So public source starts from a single fresh snapshot commit with no history.

The normative security rules are in [the desktop and tunnel security contract](../contracts/desktop-and-tunnel-security.md). The operator steps are in [the public-release runbook](../runbooks/public-release.md).

## Decision

The project decided the following.

### Audience

A free public download for any poker room, for Windows and macOS. The primary control is the on-computer controller window, gated by one shared staff PIN, with no accounts. The Cloudflare tunnel is an optional per-install advanced setting. No public hostname is shipped as a default.

### Targets

Windows x64 is an unsigned per-user NSIS installer, and SmartScreen will warn. That warning is documented in the runbook and in the public README. macOS arm64 and x64 are separate DMGs, signed with Developer ID Application and notarized. A Windows Authenticode certificate is not purchased.

### Secrets and the `release` environment

The environment `release` requires a maintainer reviewer and allows deployments from `main` only. Secrets are listed by name only:

- `CSC_LINK` (base64 of the Developer ID Application `.p12`)
- `CSC_KEY_PASSWORD`
- `APPLE_API_KEY_P8_B64` (base64 of the App Store Connect API `.p8`)
- `APPLE_API_KEY_ID`
- `APPLE_API_ISSUER`

Values never go in chat, issues, docs, or logs. The Windows job uses no secrets and stays outside the `release` environment. In the release workflow the `windows` job has no `environment` key. The two macOS jobs use `environment: release`. That split stays.

### Hosting

Status: Accepted.

Release downloads are hosted in this same public repository. That replaces a separate releases repo and its cross-repo token. The publish job uses `GITHUB_TOKEN` with `contents: write`, scoped to that job only.

The repository name is `HalPilotte/theClockPoker`, with the landing-page link scheme `releases/latest/download/<fixed-name>`. The fixed asset names are:

- `theClockPoker-mac-arm64.dmg`
- `theClockPoker-mac-x64.dmg`
- `theClockPoker-windows-x64.exe`
- `SHA256SUMS`

They are uploaded alongside the versioned names. The landing page links to `https://github.com/HalPilotte/theClockPoker/releases/latest/download/<fixed-name>`. The page does not host installer bytes. It only links to those GitHub release assets. The landing page source lives in `site/`. The page is static: no forms, no analytics or tracking, and no cookies.

### Publish gate

Building a release and publishing it are separate. The publish job runs only on manual `workflow_dispatch`, with an explicit version input, after maintainer review and the maintainer's go for that version. A maintainer approves the `release` environment deployment for that publish.

A draft is not created unless `e2e / e2e-packaged (macos-15)` and `e2e / e2e-packaged (windows-latest)` are green on that SHA, and unless the maintainer has recorded the signed-artifact click-through with screenshots. That gate is [the packaged E2E harness contract](../contracts/packaged-e2e-harness.md). The checks join the `main` ruleset only after the rollout in that contract. They are not required before that rollout.

Releases are draft first. Assets are immutable once published. There is no re-upload over a published asset. A bad byte is a new version.

### Versioning

The version is semver from `package.json`. The tag is `vX.Y.Z` on this repository. The landing page shows the current version.

### Updates

No auto-update. `publish: null` stays. That value is set in `src/packaging/builder-config.ts`. Users re-download from the landing page.

### Rollback

Rollback of a bad publish is repointing `latest`: mark the bad release as a pre-release, or drop its latest status, so `releases/latest` resolves to the previous good version. Never mutate published assets.

Migrations are forward-only. Take a data-folder backup before a downgrade. Downgrade by quitting the app, restoring that backup, then installing the older version.

The newer-schema refusal applies to every opener that runs migrations (desktop and CLI) through one shared check before any `migrate()`. It creates or changes no file in the data folder, and any temp copy lives outside it and is removed before returning.

`migrate()` spans `src/db.ts:28-47`. It applies `migrations/001_init.sql` only when `schema_migrations` has no row for that name, then inserts the name. It never deletes a row. `migrations/` contains that one file and no down script.

### Release workflow shape

The release workflow accepts a `targets` input: `all`, `win`, or `mac`. Checksums cover only the artifacts that ran.

No `pull_request` trigger may attach the `release` environment. The guard is `pullRequestAttachesRelease` in `src/packaging/secret-scan.ts`. It stays in force for every file under `.github/workflows/`.

### CI

Status: Accepted.

- `test` (ubuntu) and `macos` run on every `pull_request` (`opened`, `synchronize`, `reopened`, `ready_for_review`), with `macos` skipping drafts.
- Both also run on push to `main` and on `workflow_dispatch`.
- Job-level concurrency with cancel-in-progress, and `timeout-minutes: 15`.
- Both are required status checks on `main`. `e2e / e2e-packaged (macos-15)` and `e2e / e2e-packaged (windows-latest)` are specified by [the packaged E2E harness contract](../contracts/packaged-e2e-harness.md) and are not required checks until that contract's rollout says to add them.
- `release.yml` is `workflow_dispatch` only, never `pull_request_target`, and secrets are never exposed to pull-request workflows.

### Release preflight scans

The release preflight fails the release when a shipped file contains a deployment-specific value. Shipped files are the set `electron-builder` packs (`package.json`, `dist/**`, `electron/**` in `src/packaging/builder-config.ts`). Docs, tests, and scripts are not that set.

A tunnel-name hit means a value in tunnel-name position only. The `window.theclockpoker` preload bridge is an allowlisted product identifier. Team domain and AUD hits are non-empty literal assignments or concrete `*.cloudflareaccess.com` URLs. Placeholder labels (`example`, `<team>`, `your-team`) do not count.

The product names `theclockpoker.sqlite`, `theClockPoker`, `com.theclockpoker.highhandclock`, and `THECLOCKPOKER_` are not a tunnel name and must not fail the scan. A room's hostname, team domain, and audience come from Tunnel Setup, which starts empty.

The preflight also runs a first-run smoke test with an empty data directory and no tunnel token. The app starts, opens the controller and TV windows, and no tunnel error dialog appears. No token means no `cloudflared` child. The offline badge is not an error dialog. Window and modal behavior is gated by the [packaged E2E harness contract](../contracts/packaged-e2e-harness.md), which replaces this smoke, and the dev-Electron / Xvfb smoke, for that purpose.

A win32 smoke assertion requires that `createWindowsJob()` returns non-null. The function returns null when `process.platform` is not `win32` (`src/desktop/windows-job.ts`). The non-null assertion runs on Windows. A non-Windows run still expects null.

### Secret scan

The forbidden-reference check applies only to workflow files (`.github/workflows/**`). There is no filename exemption. A workflow that contains `secrets.APPLE_API_KEY` still fails. The repository with no secrets set passes.

Value scanning is unchanged. A secret value of 8 characters or more still fails the scan in any tracked file. Names are printed. Values are not.

### Out of scope for v1

LAN control from a second computer needs its own contract. Also out of scope: auto-update, Linux builds, and Windows code signing.

## Consequences

- Any room can install the app and run the floor with one staff PIN. No account is created. The tunnel stays off until that room opens Tunnel Setup.
- A new download does not point at a deployment-specific hostname.
- Windows users see SmartScreen. The documented path is More info, then Run anyway, after the SHA-256 check. macOS users get a notarized open.
- A release becomes public only after a separate dispatch, maintainer review, and the maintainer's go for that version. That go includes a maintainer approving the `release` environment deployment. Draft first. Published bytes stay as published.
- Users re-download. The app does not update itself.
- An older build refuses a newer database through the shared check before `migrate()`, and it does not write the data folder.
- Release assets and the landing-page source live in this repository. The page under `site/` ships no installer bytes.

## Alternatives rejected

- Cloudflare R2. Hosting the installers there needs a payment method on file.
- A separate releases repository and a cross-repo token. Downloads are GitHub Releases on this repository. The publish job uses `GITHUB_TOKEN` with `contents: write`, scoped to that job only.
- Attaching secrets to pull-request workflows, or triggering the release workflow with `pull_request_target`.
