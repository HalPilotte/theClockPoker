# Windows release review

Binding. This file is the Windows check of the exact unsigned installer on a draft release. It does not add the workflow, the static test, or the screenshot capture. The later implementation has to match it.

"MUST" and "MUST NOT" are that gate. A dispatch that has not run is UNVERIFIED until both jobs are green and Reviewer records gate B.

The decision is [ADR 0002](../adr/0002-windows-release-review-on-hosted-runner.md). Operator steps are in [the public-release runbook](../runbooks/public-release.md). The click-through this job reuses is [the packaged E2E harness contract](packaged-e2e-harness.md). Distribution stays in [ADR 0001](../adr/0001-public-distribution.md).

This contract is written against the public tree at `2f52ccb`. Placeholders are not credentials. `expected_sha256` is the digest Reviewer recorded for the draft exe. No token, no secret value, and no digest of a secret belongs in the workflow, the job summary, the log, or this file.

The workflow file is `.github/workflows/windows-release-review.yml`. It is not an input on `release.yml`, and `release.yml` does not call it.

## WRR-1. Trigger

The only trigger is `on: workflow_dispatch`. The file MUST NOT declare `pull_request`, `pull_request_target`, `push`, `workflow_call`, `workflow_run`, or `schedule`.

Both `fetch` and `review` set `if: github.ref == 'refs/heads/main'`. A dispatch whose ref is not `refs/heads/main` runs neither job.

This workflow is not a required status check on `main`. Adding it to the ruleset is outside this contract.

## WRR-2. Inputs

`release_id`, `expected_sha256`, and `expected_target` are required. `asset_name` is optional and defaults to `theClockPoker-windows-x64.exe`.

| Input | Format |
| --- | --- |
| `release_id` | A numeric string: one or more digits, nothing else. |
| `expected_sha256` | 64 lowercase hex characters. This is the digest Reviewer recorded for `asset_name`. |
| `expected_target` | The full commit SHA: 40 lowercase hex characters. |
| `asset_name` | A single file name. No slash, no backslash, not empty, not `.` and not `..`. When the input is omitted, the default name applies. |

The first step of `fetch` checks every input's format and exits non-zero on a mismatch. That step reads the values from its own step `env`. It performs no network call. No earlier step contacts the network.

No `run:` body contains `${{ inputs.` or `${{ github.event.inputs.`. A shell step receives an input only through that step's `env`, and the script quotes the variable. `with:` fields, the concurrency group, and artifact names may use `${{ inputs.* }}`.

## WRR-3. Permissions, secrets, and concurrency

Top-level permissions are exactly `permissions: {}`. Each job declares its own. The file contains no `environment:` key.

The file contains no `secrets.` reference other than `secrets.GITHUB_TOKEN`, and that reference is allowed only as [WRR-4](#wrr-4-job-fetch) states. There is no PAT and no new secret. The `release` environment is not used. `github.token` and `secrets.GITHUB_TOKEN` do not appear in workflow-level `env`, job-level `env`, or inside a `run:` body.

```yaml
concurrency:
  group: windows-release-review-${{ inputs.release_id }}
  cancel-in-progress: false
```

Every job sets `timeout-minutes`. `fetch` is 10. `review` is 45.

Every third-party `uses:` is a full 40-character commit SHA, with the version tag in a trailing comment, the same way `release.yml` and `e2e-packaged.yml` pin actions. A floating tag such as `@v4` is not allowed in this file. A `uses:` of a local workflow path is not an action SHA.

`fetch` is `permissions: contents: write`. `review` is `permissions: contents: read`. [WRR-8](#wrr-8-pre-approved-permission-raise) records why `fetch` is `write`.

## WRR-4. Job `fetch`

`fetch` runs on `ubuntu-latest`. It does not execute the installer.

`fetch` has no `actions/checkout`. It does not run npm, node, or a script from the repository. The release GET, the two asset GETs, the `package.json` GET, the draft and target checks, the version check, and the digest check are inline `run:` shell in the workflow file.

The calls are GET only:

- `GET /repos/${{ github.repository }}/releases/<release_id>`
- `GET /repos/${{ github.repository }}/releases/assets/<asset_id>` for the exe, with `Accept: application/octet-stream`
- `GET /repos/${{ github.repository }}/releases/assets/<asset_id>` for `SHA256SUMS`, with `Accept: application/octet-stream`
- `GET /repos/HalPilotte/theClockPoker/contents/package.json?ref=<expected_target>`

The `package.json` GET is the one API call added to the three above. It uses the same step-level `GH_TOKEN` env as those GETs. `ref` is `expected_target` from that step's `env`. The job reads the `version` field. The value must match `^\d+\.\d+\.\d+$`. The draft `tag_name`, with one leading `v` stripped, must equal that `version`. A mismatch fails the job. `fetch` exposes the accepted value as the job output `version`. No other API call is added.

The release id and the asset ids come from step `env`, not from a `${{ inputs.` expression inside the `run:` body. The job fails unless `draft` is true and `target_commitish` equals `expected_target`. It finds the asset whose name is `asset_name` and the asset whose name is `SHA256SUMS`, and it downloads each by asset id. It does not use `browser_download_url`.

An asset download follows GitHub's redirect and does not send the `Authorization` header to another host. The client is `gh api` or `curl -L`. `curl --location-trusted` is forbidden. That flag would forward the credential to the redirect host.

`GH_TOKEN` is set only on the steps that make those GETs, and only as step-level `env`:

```yaml
env:
  GH_TOKEN: ${{ github.token }}
```

The expression does not appear in a `run:` body, in job-level `env`, or in workflow-level `env`. A step that does not perform a GET does not receive `GH_TOKEN`.

The digest check computes the sha256 of the exe. That digest, the hex on the `SHA256SUMS` line for `asset_name`, and `expected_sha256` MUST be the same value. Compare the hex as lowercase. The line format is `sha256sum`: 64 hex characters, two spaces, then the file name. A missing line, a second line for that name, or a hex field that is not 64 hex characters fails the job.

The job summary records the release id, the tag, the target, the asset id, the asset size, and the digest.

The job uploads the exe and `SHA256SUMS` as the artifact `draft-installer-${{ inputs.release_id }}` with `retention-days: 3`. The artifact name is a `with:` field and may use `${{ inputs.release_id }}`.

## WRR-5. The file is read-only

In `.github/workflows/windows-release-review.yml`, the following are forbidden:

- Any HTTP method other than GET.
- `gh release create`, `gh release edit`, `gh release upload`, and `gh release delete`.
- `gh api` with `-X` or `--method` set to anything other than GET.
- `gh` `-f` or `-F` fields.
- `git push`.
- `actions/upload-release-asset`, or any other action whose effect is to upload a release asset.
- `curl --location-trusted`.

The API calls are the four GETs in [WRR-4](#wrr-4-job-fetch). Another API call is a change under [WRR-20](#wrr-20-change-control).

## WRR-6. Job `review`

`review` runs on `windows-latest`, `needs: fetch`, with `permissions: contents: read`. The label stays `windows-latest`.

The job does not reference `github.token` or `secrets.GITHUB_TOKEN`. Checkout and `actions/download-artifact` are the only steps that may use the Actions token. Checkout sets `persist-credentials: false` and `ref: ${{ inputs.expected_target }}`. That `ref` is a `with:` field.

The job downloads `draft-installer-<release_id>`, recomputes the sha256 of the exe, and fails unless that digest equals `expected_sha256`. This check runs before the installer is started.

The steps that install, run the click-through, and uninstall remove `GITHUB_TOKEN` and `GH_TOKEN` from the environment before they start the installer. The token that read the draft stays in `fetch`.

`actions/setup-node` at Node 22, pinned as in [WRR-3](#wrr-3-permissions-secrets-and-concurrency), is allowed. It is not a build step.

## WRR-7. Authenticode

The job runs `Get-AuthenticodeSignature` on the exe and writes the status to the job summary. `NotSigned` is expected for 0.1.0 and is not a failure. A missing status in the summary fails the job.

## WRR-8. Pre-approved permission raise

GitHub shows a draft release only to a caller with push access, so `fetch` needs `contents: write`. HTTP 403 (`Resource not accessible by integration`) and HTTP 404 are the same trigger. Run https://github.com/HalPilotte/theClockPoker/actions/runs/46268829301 returned 403. [ADR 0002](../adr/0002-windows-release-review-on-hosted-runner.md) pre-approved raising `fetch` alone to `contents: write`. That raise is applied in PR #22, merged as `b728201`. `fetch` is exactly `permissions: contents: write`. `review` is exactly `permissions: contents: read`. Neither job has any other permission. The static test in [WRR-18](#wrr-18-static-test) pins `fetch` at exactly `contents: write` and `review` at `contents: read`, with no other permission. The raise does not move `github.token`. It stays on the step-level `env` of the GET steps in [WRR-4](#wrr-4-job-fetch).

## WRR-9. Silent install

Install with:

```text
Start-Process -FilePath <exe> -ArgumentList '/S' -Wait -PassThru
```

`<exe>` is the file from the artifact. A nonzero exit code fails the job.

## WRR-10. Installed path

`review` takes `version` from the `fetch` job output. The shell step that resolves the install directory receives it through step `env` and quotes it.

Find the Uninstall entries under `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\*` first, then the same key under HKLM. A match is an entry whose `DisplayName` is exactly `theClockPoker <version>` or exactly `theClockPoker`. Exactly one entry matches in total. Zero matches, or more than one match, fails the job. The compare is the whole string. There is no regex and no prefix match. `theClockPoker 0.1.1` does not match version `0.1.0`. `theClockPoker Beta` does not match. electron-builder's default `uninstallDisplayName` is `${productName} ${version}`. Gate B run https://github.com/HalPilotte/theClockPoker/actions/runs/46271730174 showed that form.

If the matched entry has `DisplayVersion`, it must equal `version`. If `DisplayVersion` is absent, the summary records `DisplayVersion: absent`.

On zero matches or more than one match, the job fails and logs the key name, `DisplayName`, and `DisplayVersion` for every Uninstall entry whose `DisplayName` starts with `theClockPoker`. It logs nothing else. A missing `DisplayVersion` is logged as absent.

electron-builder's NSIS installer does not write `InstallLocation` on that entry. The install directory is read from that entry's `UninstallString`. The value must begin with a double-quoted path. The quoted path must end with `\Uninstall theClockPoker.exe`. The install directory is that path's parent. Anything else fails. The directory must contain `theClockPoker.exe`. That file is the installed exe.

Cross-check the same hive at `Software\<the matched entry's key name>`. If that key has an `InstallLocation` value, it must equal the install directory. The compare ignores case and a trailing backslash. A value that does not match fails the job. If that value is absent, the job writes `InstallLocation cross-check: absent` to the summary and continues.

No hardcoded or default path is used. The summary records the hive, the key name, and the install directory.

## WRR-11. Click-through

The job does not build and does not pack. It does not run `npm run build`, `electron-builder`, or `scripts/electron-builder-run.mjs`.

After `npm ci --ignore-scripts` and `npx playwright install chromium`, it runs `npm run test:e2e:packaged` with `THECLOCKPOKER_E2E_EXECUTABLE` set to the installed exe from [WRR-10](#wrr-10-installed-path) and `THECLOCKPOKER_E2E_RELEASE_REVIEW` set to `1`. The checkout is the commit `expected_target`.

At this tree, `e2e/packaged/harness.ts` imports `dist/src/packaging/fuses.js`. The implementation MUST keep the command list above sufficient when `THECLOCKPOKER_E2E_EXECUTABLE` is set. Adding `npm run build` or a pack step requires a contract amendment first.

## WRR-12. Screenshots

When `THECLOCKPOKER_E2E_RELEASE_REVIEW` is `1`, the click-through writes these four PNGs, and no other PNG, under `e2e/packaged/artifacts/release-review/`:

| File | What the picture shows |
| --- | --- |
| `01-controller.png` | The controller. |
| `02-display.png` | The display. |
| `03-high-hand-setup-saved.png` | High Hand Setup after Save, with the saved state visible. |
| `04-pin-modal.png` | The Set / Change Staff PIN dialog, with the heading and the fields visible. |

When the variable is unset, that capture is off. The pull-request matrix does not set it, and that matrix stays as it is. If any of the four files is missing, `review` fails. The workflow text names each of the four files.

## WRR-13. Review artifact

The job uploads the artifact `windows-release-review-${{ inputs.release_id }}`. The artifact holds the four screenshots and the Playwright report and traces. `retention-days` is 30. The upload step uses `if: always()`.

## WRR-14. Uninstall

After the upload, a step with `if: always()` uninstalls. It runs the UninstallString from the registry entry in [WRR-10](#wrr-10-installed-path), plus `/S`, and waits. The job then fails unless the install directory and that Uninstall registry key are gone. When the install created neither, they are already gone and that check passes.

Files under `%LOCALAPPDATA%\theClockPoker` may remain. The job summary reports whether that directory is present. The job does not fail because it remains.

## WRR-15. What a green `review` job includes

A green `review` job has recomputed the digest, reported the Authenticode status, installed, run the click-through, found all four PNGs, uploaded the artifact, and removed the install directory and the Uninstall key. A skipped uninstall is a failure.

## WRR-16. New bytes

A new draft upload is new bytes. The recorded `expected_sha256` is for one exe. A later upload of `asset_name` needs a new dispatch. An older green run does not cover the new bytes.

## WRR-17. The run does not publish

The workflow does not publish the release, does not upload a release asset, and does not attach the `release` environment. A green run leaves the release a draft.

## WRR-18. Static test

The implementation adds `test/windows-release-review-workflow.test.ts` in the same change as the workflow. The test parses `.github/workflows/windows-release-review.yml` and asserts every rule in this contract that is visible in that file:

- The trigger is `workflow_dispatch` only.
- Top-level `permissions: {}`, job permissions as in [WRR-3](#wrr-3-permissions-secrets-and-concurrency) and [WRR-8](#wrr-8-pre-approved-permission-raise), and no `environment:` key.
- No `secrets.` name other than `secrets.GITHUB_TOKEN`. `github.token` and `secrets.GITHUB_TOKEN` appear only in step-level `env` of the `fetch` steps that make the GETs.
- No `actions/checkout` step in `fetch`.
- `persist-credentials: false` on `review`'s checkout.
- No `run:` body contains `${{ inputs.` or `${{ github.event.inputs.`.
- Both jobs carry `if: github.ref == 'refs/heads/main'`.
- No `curl --location-trusted`.
- GET only, and none of the release-mutation commands in [WRR-5](#wrr-5-the-file-is-read-only).
- No `electron-builder`.
- The required inputs, their required flags, and the `asset_name` default.
- The concurrency group and `cancel-in-progress: false`.
- `timeout-minutes` 10 on `fetch` and 45 on `review`.
- The artifact names `draft-installer-<release_id>` and `windows-release-review-<release_id>`, and the retention days.
- The four screenshot names.
- `THECLOCKPOKER_E2E_RELEASE_REVIEW` and `THECLOCKPOKER_E2E_EXECUTABLE`.
- Checkout `ref` set from `inputs.expected_target`.
- `fetch` permissions are exactly `contents: write`, and `review` permissions are exactly `contents: read`, with no other permission on either job.
- The `package.json` contents GET is the only API call added to the release GET and the two asset GETs.
- `fetch` validates `package.json` `version` with `^\d+\.\d+\.\d+$` and rejects a mismatch with the draft `tag_name` after one leading `v` is stripped.
- `DisplayName` match is the exact string `theClockPoker <version>` or the exact string `theClockPoker`. The workflow rejects `theClockPoker 0.1.1` when `version` is `0.1.0`, and rejects `theClockPoker Beta`.
- When `DisplayVersion` is present it equals `version`.

The test runs under `npm test` with the other node tests. It does not dispatch the workflow. This workflow is still not a required check.

## WRR-19. Gate B

Reviewer passes the run only when all of these are true:

- `fetch` and `review` are both green.
- The digest in the job summary equals the digest Reviewer recorded.
- The four screenshots show the screens named in [WRR-12](#wrr-12-screenshots).
- Uninstall passed.
- The run metadata `head_branch` is `main`.
- The run metadata `head_sha` is a commit on `main` that contains the merged workflow, and the [WRR-18](#wrr-18-static-test) test is green on that commit.

Reviewer records the run URL. That record is gate B PASS. Anything short of that is not a pass. Publish waits on that record and on Hal's go, as the runbook says.

## WRR-20. Change control

An edit to permissions, to triggers, or to the `fetch` job's API calls requires an amendment of this contract first. The one exception is the raise in [WRR-8](#wrr-8-pre-approved-permission-raise).

## WRR-21. Limits

The `review` runner is `windows-latest`, which is Windows Server, not a consumer Windows 10 or Windows 11 PC. The run does not exercise SmartScreen or Defender prompts for the unsigned exe. Gate B proves install, launch, click-through, and uninstall of these exact bytes. It proves nothing further.

2026-11-29: WRR-10 reads the install directory from UninstallString (electron-builder 26 does not write InstallLocation on the Uninstall entry).

2026-11-29: WRR-10 matches DisplayName exactly `theClockPoker <version>` or exactly `theClockPoker`. `version` comes from `package.json` at `expected_target` and must equal the draft tag with one leading `v` stripped. WRR-8 treats HTTP 403 (`Resource not accessible by integration`) and HTTP 404 as the same trigger. The `contents: write` raise on `fetch` landed in PR #22 (`b728201`).
