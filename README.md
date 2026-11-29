# theClockPoker

theClockPoker is a desktop high-hand clock for a poker room. One computer runs the clock. A controller window is for staff, and a display window is for the TV. Staff share one PIN on that computer. There are no accounts.

An optional Cloudflare tunnel lets a phone off the premises open the controller. The clock, the TV window, and the local controller keep running when the tunnel is off.

## Download

Current installers and checksums:

- [macOS Apple silicon](https://github.com/HalPilotte/theClockPoker/releases/latest/download/theClockPoker-mac-arm64.dmg) (`theClockPoker-mac-arm64.dmg`)
- [macOS Intel](https://github.com/HalPilotte/theClockPoker/releases/latest/download/theClockPoker-mac-x64.dmg) (`theClockPoker-mac-x64.dmg`)
- [Windows x64](https://github.com/HalPilotte/theClockPoker/releases/latest/download/theClockPoker-windows-x64.exe) (`theClockPoker-windows-x64.exe`)
- [SHA256SUMS](https://github.com/HalPilotte/theClockPoker/releases/latest/download/SHA256SUMS)

Check the download before you open it.

On macOS:

```sh
shasum -a 256 -c SHA256SUMS
```

On Windows, in PowerShell, from the folder that holds the installer and `SHA256SUMS`:

```powershell
Get-FileHash -Algorithm SHA256 .\theClockPoker-windows-x64.exe
```

`Get-FileHash` prints uppercase hex. Compare it to the line for that file name without regard to case. If the digests differ, delete the file and stop.

The app does not update itself. Download a newer release from the links above.

## System requirements

- Windows x64. The installer is unsigned, so SmartScreen will warn. After the SHA-256 check, choose More info, then Run anyway. Leave SmartScreen on for the PC.
- macOS Apple silicon (arm64) and macOS Intel (x64). The app inside each disk image is signed by the developer and notarized by Apple. Open the disk that matches the Mac. If macOS says the developer cannot be verified, stop. That copy is not a good release.

## First run

Open theClockPoker. The controller window and the TV display window open on this computer. When a second display is attached, use the application menu to move the TV window onto it.

Choose Set / Change Staff PIN and set a PIN of 4 to 12 digits. The PIN stays on this computer. Add the room's sessions in Setup. Payout amounts are the ones you enter there.

The data folder is:

| OS | Folder |
| --- | --- |
| macOS | `~/Library/Application Support/theClockPoker` |
| Windows | `%LOCALAPPDATA%\theClockPoker` |

Quit the app before you copy that folder. It holds the database, the PIN file, and any tunnel token or logos this room added.

On the TV window, turn the volume up and tap the display once so the period-end sound can play. Sound can be turned off in Setup.

## Optional Cloudflare tunnel

Remote access is off until you turn it on. Open Tunnel Setup and enter your own team domain and AUD. No defaults are filled in. The tunnel stays off until a token is saved. Clearing the token stops remote access. The local controller and the TV window keep running.

## Build from source

Install Node.js 22. From this repository:

```sh
npm ci --ignore-scripts
node node_modules/electron/install.js
npm run electron:dev
```

`npm ci --ignore-scripts` uses the published database prebuild, so a local C++ compiler is not required. `electron:dev` compiles the app and opens the desktop windows.

## License

MIT. See [LICENSE](LICENSE).

To report a vulnerability, see [SECURITY.md](SECURITY.md).
