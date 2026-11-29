# Releasing a public version

How a version of theClockPoker becomes a public download. The decision is [ADR 0001](../adr/0001-public-distribution.md).

This page is for the person who cuts the release. A floor shift does not use it.

No secret value belongs in this file, in the repo, in a pull request, in an issue, or in a chat. The names below are names. Placeholders such as `<VERSION>` are the version from `package.json`. They are not a credential.

## Secrets

The maintainer sets these on https://github.com/HalPilotte/theClockPoker, in the Actions environment named `release`.

| Secret name | What it holds |
| --- | --- |
| `CSC_LINK` | Base64 of the Developer ID Application `.p12` |
| `CSC_KEY_PASSWORD` | The `.p12` password |
| `APPLE_API_KEY_P8_B64` | Base64 of the App Store Connect API `.p8` |
| `APPLE_API_KEY_ID` | The Key ID |
| `APPLE_API_ISSUER` | The Issuer ID |

There is no secret named `APPLE_API_KEY`. The workflow decodes `APPLE_API_KEY_P8_B64` to a temporary file and points the environment variable `APPLE_API_KEY` at that path. The publish job uses `GITHUB_TOKEN` with `contents: write`, scoped to that job only. The Windows job does not use the `release` environment and does not receive any of these secrets.

If a log prints a token, a `.p8`, or a certificate password, rotate the credential. Record the timestamp and the job URL. Do not paste the log line that contains the value.

## Dry run

1. Read `version` in `package.json`. That is `<VERSION>`. The public tag will be `v<VERSION>` on this repository.
2. Dispatch `.github/workflows/release.yml` from the commit you intend to release, with `version` set to `<VERSION>`, `targets` set to `all` unless one platform was named for a draft, and `publish` left off. That is the default. `win` builds the unsigned exe only. `mac` builds the two DMGs only. A draft may be partial. A release you intend to publish is `all`. Every later upload for that version, including the other platform, must be dispatched from that same commit. A different commit is refused and nothing is uploaded. The `e2e` job calls the packaged click-through for both runners on every build dispatch, including `win` and `mac`. It does not use the `release` environment and it receives no signing secrets. The Windows pack job stays outside the `release` environment. A maintainer approves the `release` environment deployment before the macOS jobs and the publish job run. While that deployment is waiting, its release status stays pending.
3. Wait until the pack jobs that ran, the packaged click-through, and the checksum job are green. The checksum job needs the click-through, so a green checksum job includes it. A skipped or failed click-through does not produce a draft.
4. Confirm the checks `e2e / e2e-packaged (macos-15)` and `e2e / e2e-packaged (windows-latest)` are green on the SHA being released. Both are required for every `targets` value, including `win` and `mac`. A docs-only success no-op does not count. Do not continue while either check is missing, skipped, or red.
5. The `publish` job in that same workflow uploads the artifacts that ran: the versioned names, the fixed names for those artifacts, and `SHA256SUMS`. With `publish` left off, the GitHub Release status stays `draft`. `releases/latest` does not move. If the draft already had assets, `SHA256SUMS` is rewritten from every asset on the draft. Binaries already on the draft are not replaced.

Fixed names, uploaded next to the versioned files `theClockPoker-<VERSION>-arm64.dmg`, `theClockPoker-<VERSION>-x64.dmg`, and `theClockPoker-<VERSION>-x64.exe`:

- `theClockPoker-mac-arm64.dmg`
- `theClockPoker-mac-x64.dmg`
- `theClockPoker-windows-x64.exe`
- `SHA256SUMS`

`SHA256SUMS` lists every asset on the draft, the versioned name and the fixed name. The two names for one binary share a digest. The line format is `sha256sum`: 64 hex characters, two spaces, the file name. While the release is a draft, a later upload rewrites this file from all of the draft's assets. A published release's file is not rewritten.

## Packaged click-through

The automated gate is [the packaged E2E harness contract](../contracts/packaged-e2e-harness.md). It launches the electron-builder output, with asar and fuses, and clicks through the windows. `electron .`, `npm run electron`, `npm run smoke:electron`, and the Xvfb path in `scripts/pack-dir.mjs` (`xvfb-run` on `scripts/packaged-smoke.mjs`) are not that gate. They used to be accepted as the first-run window check. They are not, from this runbook on.

A draft for `<VERSION>` needs both `e2e / e2e-packaged (macos-15)` and `e2e / e2e-packaged (windows-latest)` green on that SHA. The ruleset does not require those names until the contract's rollout says so. Until then, the maintainer still withholds approval when either check is missing or red on a pull request that changes more than `docs/`.

## Review

A maintainer reviews the draft for `<VERSION>` before anyone publishes it. The review covers the draft's assets, the checksum file, the unsigned Windows exe, and the notarized Mac apps. The icon record for that release has `status` `approved`. `approvedBy` is the role `maintainer`; `quote` is the approver's reply verbatim; the approver is named in `quote` or `channel`; `channel` and `approvedAt` record where and when; a prefilled option the approver clicked is not a quote.

The same review includes a click-through of the exact signed macOS app from that draft, with screenshots of the controller, the display, High Hand Setup after Save, and the Set / Change Staff PIN dialog showing its heading and fields. The automated job builds an unsigned dir. It does not replace this run. A review that has no screenshots does not cover `<VERSION>`.

The Windows check of the exact unsigned exe from that draft is a dispatch of `.github/workflows/windows-release-review.yml`. The inputs are the draft's `release_id`, the Reviewer's recorded `expected_sha256` for `theClockPoker-windows-x64.exe`, and the release's `expected_target`. The binding rules are [the Windows release review contract](../contracts/windows-release-review.md). The decision is [ADR 0002](../adr/0002-windows-release-review-on-hosted-runner.md). Publish only after Reviewer records gate B PASS with the run URL and the four screenshots, and after Hal's go. This run never publishes and never touches the `release` environment. A new draft upload (new bytes) requires a new run.

A review for a different version does not cover `<VERSION>`. A commit comment is not that review, and it is not the environment deployment.

## Publish

1. Confirm the dry-run draft for `<VERSION>` contains all four fixed names. If a name is missing, do not publish. Build the missing target into that draft, or cut a new version. Confirm again that `e2e / e2e-packaged (macos-15)` and `e2e / e2e-packaged (windows-latest)` were green on that SHA, and that the maintainer's macOS screenshots are on the review. Publish only after Reviewer records gate B PASS for this draft's Windows exe, with the run URL and the four screenshots, and after Hal's go. That run never publishes and never touches the `release` environment. A new draft upload (new bytes) requires a new run.
2. Confirm the icon record `status` is `approved`. `approvedBy` is the role `maintainer`; `quote` is the approver's reply verbatim; the approver is named in `quote` or `channel`; `channel` and `approvedAt` record where and when; a prefilled option the approver clicked is not a quote.
3. A maintainer approves the `release` environment deployment. The release status stays `draft` until that deployment succeeds and the publish job finishes.
4. Dispatch `.github/workflows/release.yml` again from that same commit, with `version` set to `<VERSION>` and `publish` set to true. The pack jobs, signing, and the click-through do not run. The job uploads nothing. It downloads the existing draft and publishes it only when `SHA256SUMS` matches those bytes and each fixed name has the same digest as its versioned twin. If no draft exists, the job fails. A partial draft stays a draft. A draft built from another commit is refused. The job does not replace a file on a published release.
5. The tag on this repository is `v<VERSION>`. After the job, the GitHub Release status is `published`.
6. Leave the bytes alone after this. A wrong file is a new version, draft first, with a new go.

`publish: null` stays in the app. Users re-download. This runbook does not turn on auto-update.

The landing page source lives in `site/`. Publishing a GitHub release does not deploy that page. Deploying the page is a separate maintainer go. When the page is deployed, it shows `<VERSION>` and links to `https://github.com/HalPilotte/theClockPoker/releases/latest/download/<fixed-name>`.

## Verification

Download the four fixed links. They are the paths under `https://github.com/HalPilotte/theClockPoker/releases/latest/download/` plus the file name.

On a Mac:

```sh
shasum -a 256 -c SHA256SUMS
```

Then open the disk that matches the Mac. Gatekeeper should accept the app on a normal open. If macOS says the developer cannot be verified, do not use Open Anyway, and do not disable Gatekeeper. The release failed. Leave the draft unpublished if you have not published it yet, or roll it off `latest` if you have.

On Windows, in PowerShell, from the folder that holds the exe and `SHA256SUMS`:

```powershell
Get-FileHash -Algorithm SHA256 .\theClockPoker-windows-x64.exe
```

Compare the digest to the line for that file name. `Get-FileHash` prints uppercase hex. The file may be lowercase. Ignore case. If they differ, delete the exe and do not continue.

SmartScreen will warn. That warning is expected, because the exe is unsigned. Choose More info, then Run anyway. Do not turn SmartScreen off for the PC.

## Rollback

Rollback means repointing `releases/latest` to the previous release. Assets are immutable. Do this when a published version is bad. Do not replace a file on that release.

1. On `HalPilotte/theClockPoker`, mark the bad release as a pre-release, or drop it as the latest release, so `releases/latest` resolves to the previous good version. The GitHub Release status of the bad version is no longer the latest.
2. Leave the bad release's assets as they were uploaded. A fix is a new version.

Someone who already installed the bad build rolls their data back the same way:

1. Quit theClockPoker.
2. Restore the copy of the data folder taken before the upgrade. Replace the whole folder. Do not delete rows from `schema_migrations`.
3. Install the older version.

Migrations are forward-only. Every opener that runs migrations (desktop and CLI) refuses a database that contains a migration name it does not know. The check runs before `migrate()`. It creates or changes no file in the data folder. Any temp copy lives outside that folder and is removed before the check returns. The restored backup is how that computer opens again.

## Back up the data folder before every upgrade

Quit the app first, so the database, its WAL file, and its shm file are still. Copy the whole folder, not only `theclockpoker.sqlite`. The folder also holds `config.json`, the tunnel token if this room set one, branding, and `backups/`.

| OS | Folder |
| --- | --- |
| macOS | `~/Library/Application Support/theClockPoker` |
| Windows | `%LOCALAPPDATA%\theClockPoker` |

Keep the copy until the new version has run a session you would hate to lose. The app's own file under `backups/` is the copy it takes before a schema migration. It is not a substitute for this folder copy. Do this before every upgrade, including an upgrade that does not change the schema.
