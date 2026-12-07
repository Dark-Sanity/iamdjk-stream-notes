# IamDJK Stream Notes

A small Windows app for stream nights. It sits in the system tray and:

- **Pops up when OBS opens** with a pre-stream checklist (Camera on? Water got? Microphone muted? ...). The list is yours to edit.
- **Keeps a checklist per kind of stream.** Save named presets (one for each game, say) and switch between them with one click.
- **Takes a note in two seconds.** A global shortcut (Alt+Shift+N by default, changeable in Settings) opens a tiny box over whatever is on screen: type, Enter, gone.
- **Takes reminders from mods.** A mod types `!reminder fix the sound alert` in chat, Firebot passes it on, and it lands in the list with the mod's name on it.
- **Recaps when OBS closes**, so nothing noted during the stream is forgotten.
- **Stays off the stream.** The window is excluded from screen capture by default, so viewers do not see the notes even with a full-display capture.
- **Updates itself when asked.** **Settings > Updates > Check for updates** looks for a newer version here on GitHub and can install it.

## Download and install

1. Open the [latest release](../../releases/latest) and download `IamDJK-Stream-Notes-Setup-<version>.exe`.
2. Run it. It installs for your Windows user (no admin needed), adds a desktop shortcut and starts the app.
3. Windows shows "Windows protected your PC" the first time, because the installer is not code-signed. Choose **More info**, then **Run anyway**.

The app then waits in the system tray, next to the clock, and comes forward when OBS opens.

## Updating

In the app: **Settings > Updates > Check for updates** (also in the tray icon's right-click menu). If a newer version is out, **Download and install** fetches it, closes the app, installs it and opens the app again, in about a minute. Notes, checklists and settings are kept.

The app only checks when asked. Version 0.1.0 has no update button, so going from 0.1.0 to a newer version means downloading the installer once more and running it over the top.

## Firebot setup (once)

In the app: **Settings > Firebot > Copy**. Then in Firebot:

1. **Commands** > add a custom command with the trigger `!reminder`.
2. Under **Restrictions**, add a **Permissions** restriction for **Moderator** and **Streamer**, so only mods can run it.
3. Add the effect **HTTP Request**. Method `GET`, URL: paste the copied address. It looks like
   `http://127.0.0.1:7472/reminder?key=...&from=$user&text=$encodeForUrl[$arg[all]]`
4. Optional: add a **Chat** effect: `Noted for after stream, $user.`
5. Save and type `!reminder test` in chat.

If Firebot shows `$user` or `$arg[all]` as unknown, pick them again from its **$vars** button. The **Send a test reminder** button in Settings checks the app's side of the link without needing Firebot.

## How the two connections work

**OBS.** Every few seconds the app looks at the list of running programs (`tasklist`). If `obs64.exe` is there, OBS is open. Nothing to set up in OBS: no plugin, no password, no WebSocket. OBS with the StreamElements add-on (SE.Live) is the same program and is noticed the same way. Closing OBS and opening it again straight away counts as a new stream, because Windows gives the new OBS a new process number.

**Firebot.** The app runs a tiny web server that only your own PC can reach (`127.0.0.1`, port 7472). Firebot calls it with the reminder. The address includes a key the app generates on first run, so nothing else on the PC can add notes by accident.

**Updates.** When asked, the app reads this repository's latest release from GitHub (`api.github.com`) and compares its version number with its own. To install, it downloads that release's installer from `github.com`, checks the size and SHA-256 that GitHub lists for it, and runs it. Nothing about the PC or the notes is sent. This is the only time the app uses the internet, and it needs this repository to stay public.

## Where the notes live

`%APPDATA%\IamDJK Stream Notes\notes.json`, with `notes.backup.json` beside it (the last good copy from the previous start). **Settings > Notes file > Show in folder** opens it. Nothing is uploaded anywhere. Updating or reinstalling the app leaves this folder alone.

## Folders

| Folder | What it is |
| --- | --- |
| `ui/` | The whole interface. The browser preview and the Windows app load these same files. `core.js` holds every rule about notes and the checklist. |
| `desktop/` | The Windows app (Electron): tray, OBS watch, Firebot listener, shortcut, notes file, update check. |
| `test/` | Unit tests, plus `app.smoke.js`, which drives the real app end to end, and `update.windows.js`, which installs the app and has it update itself. |
| `assets/` | The logo: original and the transparent cut-out. |

## How the installer is built

Every push to `main` runs the **Build** workflow on a Windows machine. It runs the tests, starts the built app and checks the OBS and Firebot paths on real Windows, and builds the installer. It then installs that installer, has the installed app update itself to a second build numbered 99.0.0, and checks the app comes back with its notes. Last, it puts the installer on the [Releases](../../releases) page.

**To ship an update, raise `version` in `desktop/package.json`** (`npm version patch --no-git-tag-version` in `desktop/`) and push to `main`. Installed copies compare version numbers, so they only see a release with a higher number. A build with the same version number replaces the installer on that release, which changes what new downloads get but is invisible to copies already installed.

## Working on it

```
cd desktop
npm install
npm start            # run the app from source
npm test             # unit tests
npm run smoke        # end-to-end run of the real app (Linux: xvfb-run -a npm run smoke)
npm run dist         # build the installer (on Windows)
```

To try the page alone, open `ui/index.html` through any static server; without the desktop app it runs in preview mode with a test bench that fakes OBS and Firebot. The preview also has a guide page (`ui/guide.js`, at `#guide`) that explains every part of the app next to a sample of it. Its samples use the app's own styles and defaults, so check it after changing how something looks or behaves.

Test switches (environment variables): `DJK_DATA_DIR` points the app at another notes folder, `DJK_OBS_NAMES` changes which program names count as OBS, `DJK_FAST_POLL=1` checks for OBS several times a second, `DJK_UPDATE_API` points the update check at a pretend release page (only an `http://127.0.0.1:<port>/` address is accepted).
