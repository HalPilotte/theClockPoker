# ADR 0002: Windows release review on a hosted runner

- Status: Accepted.
- Date: 2026-11-29.

## Context

Hal has no Windows PC. The public-release runbook required a maintainer to click through the unsigned Windows exe from the draft and keep four screenshots. That human Windows click-through is replaced by an automated GitHub-hosted Windows test of this exact installer.

The macOS click-through of the exact signed app stays a maintainer action. This ADR does not change it.

The binding rules are in [the Windows release review contract](../contracts/windows-release-review.md). The operator steps are in [the public-release runbook](../runbooks/public-release.md). Distribution stays in [ADR 0001](0001-public-distribution.md).

## Decision

The Windows check is a new workflow, `.github/workflows/windows-release-review.yml`, triggered only by `workflow_dispatch`. It is a separate file. It is not an input on `release.yml`.

`release.yml` is the wrong file for this check. Its jobs hold the `release` environment and the signing secrets, and the file contains the publish path. The review stays in its own file, with no `environment` key. A static test can then read that one file and check "no signing secrets, cannot publish." A review re-run does not pack and does not publish.

### Token

The draft asset is read with the workflow's own `GITHUB_TOKEN`, in a dedicated `fetch` job on `ubuntu-latest`. GitHub shows a draft release only to a caller with push access, so that job is expected to need `contents: write`. Builder starts the job at `contents: read`. If a run shows the draft is invisible (HTTP 404), Builder raises the `fetch` job alone to `contents: write` and records the run URL in the pull request that makes the raise. This ADR pre-approves that raise. It needs no amendment. There is no PAT, no new secret, and no `release` environment. The token is never present in the job that runs the installer.

## Consequences

- The runner is Windows Server (`windows-latest`), not a consumer Windows 10 or Windows 11 PC.
- The run does not exercise SmartScreen or Defender prompts for the unsigned exe.
- A green run proves install, launch, click-through, and uninstall of these exact bytes. It proves nothing further.
- The run does not publish, and it does not attach the `release` environment.
- A new draft upload is new bytes and needs a new run.
- The macOS click-through in the runbook stays as written.

## Alternatives rejected

- An input on `release.yml`. The review would sit in the file that holds the signing secrets and the publish path.
- A fine-grained PAT. That is a new long-lived secret, and draft visibility with that token is uncertain.
- Downloading via `browser_download_url`. That URL is not available for a draft without authentication.
