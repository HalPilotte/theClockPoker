# Desktop and tunnel runbook

The install for a room that already has the desktop app. Public distribution is [ADR 0001](../adr/0001-public-distribution.md). The security rules are in [the contract](../contracts/desktop-and-tunnel-security.md). The repository is https://github.com/HalPilotte/theClockPoker.

Daily use of the installed app does not need a terminal. The Windows install has one hash check, because that exe is unsigned. Building a release needs a terminal and is in [Maintainer: signing](#maintainer-signing) at the bottom. That section is for the person who cuts the release, not for a floor shift.

Placeholders are not real secrets. `<TUNNEL_TOKEN>`, `<TEAM_DOMAIN>`, `<AUD_TAG>`, `<PUBLIC_HOSTNAME>`, and `<KEYCHAIN_PROFILE>` show where a value goes. They are not the value. Examples use `clock.example` for a hostname this room configures. The app ships no default public hostname, team domain, or AUD.

## Which disk

Three downloads. Use one.

| Machine | File |
| --- | --- |
| Intel Mac | `theClockPoker-mac-x64.dmg` |
| Apple silicon Mac | `theClockPoker-mac-arm64.dmg` |
| Windows x64 PC | `theClockPoker-windows-x64.exe` |

On a Mac, the processor line is in Apple menu → About This Mac. Intel uses the x64 disk. An Apple M-series chip uses the arm64 disk. The other disk will not run. There is no universal disk, on purpose.

Each download has a published SHA-256 in `SHA256SUMS`. On a Mac, Gatekeeper's check is the notarization ticket, so the hash is optional. On Windows the hash is required. The Windows exe is unsigned. This runbook does not turn SmartScreen off, and it does not tell you to bypass a Mac warning.

## Install on a Mac

The disk is signed with a Developer ID Application certificate and notarized. A normal open is the whole install. There is no right-click Open, no Privacy & Security override, and no `xattr` command in this procedure.

1. Confirm About This Mac matches the disk you downloaded.
2. Open the `.dmg`. Drag theClockPoker to Applications.
3. Eject the disk. Open the app from Applications.
4. The first launch should open the Controller with no Gatekeeper dialog.

Stop if macOS says the app is from an unidentified developer, or that it cannot be opened because the developer cannot be verified. That build failed the release gate. Do not use Open Anyway. Do not disable Gatekeeper. Report it and wait for a disk that opens cleanly.

The first launch creates a new database in `~/Library/Application Support/theClockPoker`. It refuses to start if that folder holds a trial `clock.db`, and it refuses to start if it finds a `config.json` with no database next to it. Sessions are empty until you add them in Setup. The database file is `theclockpoker.sqlite`. Both refusals are covered in [Upgrading a CLI or trial install](#upgrading-a-cli-or-trial-install).

## Install on Windows

The exe is not signed. SmartScreen will warn. That warning is expected. Disabling SmartScreen for the whole PC is not a step in this runbook.

1. Put the exe and `SHA256SUMS` in the same folder.
2. Check the hash before you click through SmartScreen. Open PowerShell in that folder and run:

```powershell
Get-FileHash -Algorithm SHA256 .\theClockPoker-windows-x64.exe
```

`Get-FileHash` prints uppercase hex. The checksum file may be lowercase. Compare the two digests ignoring case. The filename on the line must be the file you hashed. If they differ, delete the exe. Do not continue.

3. Run the exe. At "Windows protected your PC", choose More info, then Run anyway.
4. The installer is per-user. It does not ask for a service account. Accept the default folder.

This PowerShell check is the one command in the operator flow. The rest of the shift uses the app menu.

The app keeps its data in `%LOCALAPPDATA%\theClockPoker`. It does not use the Roaming folder, and it does not use `ProgramData`. First launch creates a new database there (`theclockpoker.sqlite`). It does not open a trial database.

## First-run sessions

The clock starts with no sessions. That is intentional. A previous install's sessions are not copied. The previous PIN is not copied either. Set it again from the app menu.

1. Open Setup from the Controller.
2. Add this room's sessions. Name, start, end, interval, and payout are the fields.
3. Confirm the clock. The TV header becomes the session name you typed, for example `Daily High Hands`. There is no extra "Current Session" line. The countdown stays under that header.

A second room gets its own install and its own sessions. Do not copy `theclockpoker.sqlite` from one PC to another.

## Set the staff PIN

The app menu opens a small setup window. It does not ask the Controller page to set the PIN.

1. Open theClockPoker.
2. Menu → Set / Change Staff PIN.
3. Enter 4 to 12 digits, twice. They must match. There is no default PIN. A PIN of all one digit, or a straight run such as 1234 or 9876, is refused.
4. The Controller signs out. Sign in with the new PIN.

The new PIN works immediately. You do not restart the app. Until a PIN is set, the TV display still runs and hand changes return an error.

Reset Write Lock is the next menu item. It opens its own confirm window. Use it only after the app has locked writes because of repeated bad PINs (the 100-failure stop). It clears that stop for both the room Controller and the remote tunnel. It does not change the PIN. Twenty bad PINs inside fifteen minutes on one of those surfaces still lock that surface for five minutes, and this menu item does not skip that wait. Bad PINs from the internet do not lock the Controller on the desk, and the reverse.

Do not put the PIN in a chat, an issue, or a screenshot of the dialog.

## Room logos

Setup has two optional logo slots: top-left and top-right. They are the corners of the TV page.

1. Open Setup.
2. Under Room logos, choose a file for a corner, or leave it empty.
3. The file must be PNG, JPEG, or WebP, and 512 KB or smaller. Other types are refused. A picture wider or taller than 2048 pixels is refused.
4. Save. The TV updates without a restart. Replace overwrites that corner. Clear deletes it.

Leave a corner empty for a blank corner. The app does not ship a default room logo or a default third-party logo. If the logo files are deleted from the data folder, those corners go blank and the clock keeps running. The application icon is separate from these corners. It is the mark shipped with the app.

## HDMI TV

1. Connect the TV to the computer with HDMI. Set the TV input to that port.
2. On the computer, pick Extend, not Mirror. The Controller stays on the computer's own screen.
3. Menu → Open/Move TV Display.

The clock opens borderless and fullscreen on the TV. It is not a browser window you have to babysit. While that window is open the app asks macOS or Windows not to sleep the display. Closing the TV window releases that request.

The header on the TV is the active session name. You should not see a separate "Current Session" label. The countdown remains.

Menu → Toggle TV Fullscreen gives the window back its frame if you need to drag it. Open/Move TV Display sends it to the HDMI panel again.

If no second display is connected, the TV window opens beside the Controller and does not cover it. Plug the HDMI in and use Open/Move TV Display. Do not unplug the computer's own screen to force the clock fullscreen. You would have no Controller.

A TV that can only open a browser, and cannot be this window, is the exception to the default. That exception is `--lan`, it is off unless someone explicitly turns it on, and it is a separate listener from the app windows and from the tunnel. It puts a third port on plain HTTP on the room network. Do not turn it on for a phone. The phone uses the tunnel.

## Cloudflare, one time

Remote access is optional. The room uses its own hostname, team domain, and AUD. Nothing is filled in by default. The plan for one room's own staff is Cloudflare Zero Trust Free. Do not start a paid plan for this install.

Turn on two-factor authentication for the Cloudflare account before you create a tunnel. A password alone is not enough for an account that can publish the clock.

Do this once, from a browser, signed into the Cloudflare account that owns the hostname. Dashboard labels move. If a label below is gone, meet the requirement in the sentence rather than hunting for the old label.

1. Create one tunnel for this room. Connector type is cloudflared. Name it for this room. Do not create a second tunnel for the same install.
2. The wizard shows a token once. Copy it into a password manager. That value is `<TUNNEL_TOKEN>`. Do not put it in git, and do not paste it into an issue. The examples in these docs are not a token.
3. Add a public hostname. Hostname `<PUBLIC_HOSTNAME>` (the examples below use `clock.example`). Service type HTTP. URL `http://127.0.0.1:8081`. That port is the tunnel listener. Do not use `8080`. `8080` is the Controller and the TV, and `cloudflared` is not allowed to connect there.
4. Leave HTTP Host Header empty. Do not type `clock.example` into that override, and do not type `127.0.0.1`. Unset means Cloudflare forwards the browser's Host unchanged. If the field is set to `127.0.0.1`, the app rejects every public request.
5. Access → Applications → Add an application → Self-hosted. Domain `clock.example`, standing in for `<PUBLIC_HOSTNAME>`. Leave the path covering the whole host. Policy action Allow. Include the staff who should reach this clock. Set the Access session duration to 12 hours, the same lifetime as the staff PIN cookie.
6. Open the application you just saved. Copy the Application Audience (AUD) tag. That value is `<AUD_TAG>`. Copy the team name from the Access URL, the label in `https://<TEAM_DOMAIN>.cloudflareaccess.com`. The team domain is that label only, not the full URL. Enter the label this account actually uses. There is no default.
7. Caching → Cache Rules → Create a rule. When the hostname equals `<PUBLIC_HOSTNAME>`, action Bypass cache. Save and deploy. Without this, Cloudflare can store a copy of the Controller.

Then, on the room machine, in the app:

1. Menu → Tunnel Setup. This opens the app's own window, not a page inside the Controller.
2. Paste the token, the team domain, and the audience tag into the three fields. Leave "Public TV page" off. Off means the whole site, including the display, asks for an Access login. On would publish the current hand, and any logo you uploaded, to anyone who has the URL. Leave it off unless this room has decided, in writing, to publish the display.
3. Save. The dialog should then say the token is set, and it should not show the token again.

From a phone that is not on the room network, open `https://clock.example/control`, using this room's real hostname in place of `clock.example`. Access asks for the staff login, then the app asks for the PIN. Both are required. After Access sends you back, the PIN login should stick. You should not have to sign in to Access a second time just to make the cookie appear. The HDMI TV does not use this URL. It is a local window.

To rotate the token, create a new connector token in the dashboard, paste it into Tunnel Setup, then revoke the old token in the dashboard. Revoke means the old value cannot start `cloudflared` again. Do not keep both.

## When the internet drops

Do nothing to the app.

The Controller and the HDMI window keep running. The badge on the Controller reads `Remote access offline — local clock active`. Hands, the countdown, and a printer on the room network keep working. The printer path does not go through Cloudflare. `https://clock.example` will fail for phones until the ISP returns. When it returns, the badge clears by itself. Do not reinstall, and do not re-paste the token.

## Upgrading a CLI or trial install

This build uses a new default data folder for the CLI and the trial: the one whose final segment is `theclockpoker-high-hand-clock`. The new build does not read, move, copy, change, or delete a previous data folder. Sessions, hand history, and the staff PIN stay in that previous folder. After you upgrade, the CLI starts empty and has no PIN. Set the PIN again before you change a hand; until you do, hand changes return an error. To get back to the previous build, start it again. It finds its own data where it left it. Do not delete the previous folder until you are sure you do not need it.

If the app refuses to start because it found a `config.json` with no database next to it, move the file out of the data folder, then start again. The app never reads it. The file may hold this app's own PIN or tunnel settings from an earlier install, so keep the copy until you are sure you do not need it.

## Rollback

Going back to a previous program is stopping and uninstalling the desktop app. The desktop app does not read or change another program's database, so there is no file to restore into it. A CLI or trial install rolls back the same way: start that build. Its data folder was never touched.

Do the tunnel half before you quit. Quitting first leaves a token on disk that will reconnect the next time someone opens the app.

1. Menu → Tunnel Setup → clear the token. The tunnel process should stop.
2. In the Cloudflare dashboard, revoke that connector token, and remove this room's public hostname (or disable the tunnel). Revoking the token is the kill switch for a copied token file. Removing the hostname is the kill switch at the edge. Do both.
3. Quit theClockPoker.
4. On a Mac, open Activity Monitor and confirm `cloudflared` is not running. On Windows, open Task Manager and confirm the same. If it is still running, end that process. It is the tunnel, not the clock.
5. Drag the app to Trash on a Mac, or run the uninstaller on Windows. Uninstall does not delete the data folder. Delete `%LOCALAPPDATA%\theClockPoker` or `~/Library/Application Support/theClockPoker` only when you mean to drop the hands that were entered in the desktop app.
6. If you still want the previous program, start that program the way you started it before. Leave it on its own folder. Do not point it at `theClockPoker`.

## Maintainer: signing

This section is for the release build. A room install does not use it. No secret value belongs in this file, in the repo, in a pull request, or in a chat. The names below are names.

The release uses a Developer ID Application certificate. Do not buy a Windows certificate under this runbook.

The release script must exit non-zero before `electron-builder` runs if any required signing or notarization variable is missing. `electron-builder` 26.18.1 only prints a warning when notarization credentials are absent. A warning is not good enough. Do not ship that disk.

`cloudflared` stays Cloudflare's binary. Do not re-sign it. The pack config ignores it. Its Team ID stays `68WVV388M8`. The app's Team ID is the Developer ID team's, and it must not be `68WVV388M8`. If Apple's notary service rejects the disk because of that nested signature, stop and report it. Do not sign over Cloudflare's signature.

### Local Mac

1. On the build Mac, create or export nothing into the repository. Install the Developer ID Application certificate into the login Keychain through Xcode or the Apple developer site. The certificate's private key stays in the Keychain.
2. Put the App Store Connect API key, a `.p8` file, outside the repository. Note its Key ID and Issuer ID in the password manager, not in git.
3. Store the notary credentials in the Keychain under a profile this machine chooses. `<KEYCHAIN_PROFILE>` is that profile's name. It is not a secret value to commit.

```sh
xcrun notarytool store-credentials "<KEYCHAIN_PROFILE>" \
  --key <path-outside-the-repo>/AuthKey.p8 \
  --key-id "<KEY_ID>" \
  --issuer "<ISSUER_ID>"
```

4. Cut the two disks as separate builds, x64 and arm64. The release config sets `hardenedRuntime: true` and the one-key entitlements plist. It does not set `identity` to `null`. It does set `signIgnore` so `cloudflared` is not signed again.
5. Point the build at the profile with `APPLE_KEYCHAIN_PROFILE=<KEYCHAIN_PROFILE>`. Export `THECLOCKPOKER_RELEASE=1` for a release pack. A variable with a retired prefix in the shell profile or CI settings is ignored by the app and fails the release preflight. Unset it. A stale release variable of that shape used to leave `notarize` off and produce an unnotarized disk. If a release disk fails `spctl` or `stapler`, check that first. A local directory pack leaves `THECLOCKPOKER_RELEASE` unset.
6. Confirm the icon files before `electron-builder` runs. All four must exist and be tracked (`git ls-files --error-unmatch`): `build/icon-source.svg`, `build/icon.png` (1024×1024), `build/icon.icns`, and `build/icon.ico`. The builder config names `build/icon.icns` as `mac.icon`, `build/icon.ico` as `win.icon`, and `build/icon.png` as `linux.icon`. If any file is missing or untracked, stop. The preflight exits non-zero. Do not pack with the default Electron icon. `docs/assets/icon-approval.json` must already hold matching SHA-256s for those files, the preview, and the three PWA icons. Its `status` is `approved`. `approvedBy` is the role `maintainer`; `quote` is the approver's reply verbatim; the approver is named in `quote` or `channel`; `channel` and `approvedAt` record where and when; a prefilled option the approver clicked is not a quote.
7. Mount the `.dmg`. Run all three commands on `theClockPoker.app` inside the mounted volume. All three must succeed before you upload anything. `stapler` checks the app, not the disk image. `electron-builder` 26.18.1 staples the app. After the pack, read the `electron-builder` log. If it contains `default Electron icon is used`, do not upload. That phrase is a failed release.

```sh
codesign --verify --deep --strict --verbose=2 "/Volumes/<disk>/theClockPoker.app"
spctl --assess --type execute --verbose "/Volumes/<disk>/theClockPoker.app"
xcrun stapler validate "/Volumes/<disk>/theClockPoker.app"
```

`spctl` should say the app is accepted. If it does not, do not distribute the disk and do not use Open Anyway.

Also confirm `codesign -dv` on the bundled `cloudflared` shows Team ID `68WVV388M8` and the Hardened Runtime, and that `shasum -a 256` of that file still matches the pin in [the security contract](../contracts/desktop-and-tunnel-security.md).

8. Publish the `sha256sum` file for both disks and, from the Windows job, the exe.

### CI

The macOS release workflow runs in a protected GitHub environment named `release`. A maintainer approves the `release` environment deployment. The secrets on that environment are:

| Secret name | What it holds |
| --- | --- |
| `CSC_LINK` | Base64 of the Developer ID `.p12` |
| `CSC_KEY_PASSWORD` | The `.p12` password |
| `APPLE_API_KEY_P8_B64` | Base64 of the `.p8` file |
| `APPLE_API_KEY_ID` | The Key ID |
| `APPLE_API_ISSUER` | The Issuer ID |

There is no secret named `APPLE_API_KEY`. That name is easy to confuse with the file path `@electron/notarize` reads. The workflow writes the decoded `.p8` to a temporary file with mode `0600`, exports `APPLE_API_KEY_PATH` as that path, and sets `APPLE_API_KEY` to the same path. It does not set `APPLE_API_KEY` to the key bytes. The file is deleted before the job ends.

The script checks that all five secrets are non-empty and exits non-zero if one is missing, before it calls `electron-builder`. The same preflight exits non-zero if an icon file is missing or `git ls-files --error-unmatch` fails for it, if `docs/assets/icon-approval.json` is missing or its hashes do not match, or if any environment variable starts with a retired prefix. The macOS pack steps in `.github/workflows/release.yml` export `THECLOCKPOKER_RELEASE: '1'`. They do not export a retired name. The Windows job does not set `THECLOCKPOKER_RELEASE`, does not get these secrets, and does not sign.

Release checklist for the workflow, in order:

1. Secrets present, and no retired-prefix variable set, or the job stops before `electron-builder`.
2. The icon files are present and tracked (`git ls-files --error-unmatch`), or the job stops before `electron-builder`.
3. `mac.icon` is `build/icon.icns`, `win.icon` is `build/icon.ico`, and `linux.icon` is `build/icon.png`.
4. `docs/assets/icon-approval.json` hashes match the icon bytes, the preview, and the PWA icons. `status` is `approved`. `approvedBy` is the role `maintainer`; `quote` is the approver's reply verbatim; the approver is named in `quote` or `channel`; `channel` and `approvedAt` record where and when; a prefilled option the approver clicked is not a quote.
5. The `electron-builder` log does not contain `default Electron icon is used`. If it does, the job fails.
6. `codesign`, `spctl`, and `stapler validate` succeed on `theClockPoker.app` inside the mounted `.dmg`.

Pull requests do not get this environment.

A Windows Authenticode secret is not created. The Windows artifact is supposed to be unsigned. The release fails if that job starts signing.

If a log prints a token, a `.p8`, or a certificate password, rotate the credential. Record the timestamp and the job URL. Do not paste the log line that contains the value.

## Releasing a public version

Public downloads for any poker room follow [Releasing a public version](public-release.md). That runbook is the procedure: secret names, the dry run, maintainer review, the `release` environment deployment, publish, verification, rollback, and the data-folder backup before every upgrade. This page stays the install for a room that already has the app. A public download does not use a sample hostname as a default.
