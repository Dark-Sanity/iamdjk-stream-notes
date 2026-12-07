# IamDJK Stream Notes

A small Windows app for stream nights. It sits in the system tray and:

- **Pops up when OBS opens** with a pre-stream checklist (Camera on? Water got? Microphone muted? ...). The list is yours to edit.
- **Keeps a checklist per kind of stream.** Save named presets (one for each game, say) and switch between them with one click.
- **Takes a note in two seconds.** A global shortcut (Alt+Shift+N by default, changeable in Settings) opens a tiny box over whatever is on screen: type, Enter, gone.
- **Takes reminders from mods.** A mod types `!reminder fix the sound alert` in chat, Firebot passes it on, and it lands in the list with the mod's name on it.
- **Recaps when OBS closes**, so nothing noted during the stream is forgotten.
- **Stays off the stream.** The window is excluded from screen capture by default, so viewers do not see the notes even with a full-display capture.

## Download and install

1. Open the [latest release](../../releases/latest) and download `IamDJK-Stream-Notes-Setup-<version>.exe`.
2. Run it. It installs for your Windows user (no admin needed), adds a desktop shortcut and starts the app.
3. Windows shows "Windows protected your PC" the first time, because the installer is not code-signed. Choose **More info**, then **Run anyway**.

The app then waits in the system tray, next to the clock, and comes forward when OBS opens.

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

**OBS.** Every few seconds the app looks at the list of running programs (`tasklist`). If `obs64.exe` is there, OBS is open. Nothing to set up in OBS: no plugin, no password, no WebSocket.

**Firebot.** The app runs a tiny web server that only your own PC can reach (`127.0.0.1`, port 7472). Firebot calls it with the reminder. The address includes a key the app generates on first run, so nothing else on the PC can add notes by accident.

## Where the notes live

`%APPDATA%\IamDJK Stream Notes\notes.json`, with `notes.backup.json` beside it (the last good copy from the previous start). **Settings > Notes file > Show in folder** opens it. Nothing is uploaded anywhere.

## Folders

| Folder | What it is |
| --- | --- |
| `ui/` | The whole interface. The browser preview and the Windows app load these same files. `core.js` holds every rule about notes and the checklist. |
| `desktop/` | The Windows app (Electron): tray, OBS watch, Firebot listener, shortcut, notes file. |
| `test/` | Unit tests, plus `app.smoke.js`, which drives the real app end to end. |
| `assets/` | The logo: original and the transparent cut-out. |

## How the installer is built

Every push to `main` runs the **Build** workflow on a Windows machine. It runs the tests, starts the built app and checks the OBS and Firebot paths on real Windows, builds the installer and puts it on the [Releases](../../releases) page. A build with the same version number replaces the installer on that release. To start a new release, raise `version` in `desktop/package.json`.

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

Test switches (environment variables): `DJK_DATA_DIR` points the app at another notes folder, `DJK_OBS_NAMES` changes which program names count as OBS, `DJK_FAST_POLL=1` checks for OBS several times a second.
