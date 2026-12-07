"use strict";
/* IamDJK Stream Notes: the Windows app.
   Lives in the system tray, watches for OBS, listens for Firebot, and owns
   the notes file. The window itself is the same page as the browser preview. */
const { app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, nativeImage, shell, clipboard, screen, protocol, session, net } = require("electron");
const fs = require("fs");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const { spawn } = require("child_process");

const { createStore } = require("./lib/store");
const { createObsWatch, defaultNames } = require("./lib/obs-watch");
const { createFirebotListener } = require("./lib/firebot-listener");
const { createUpdater, PAGE_URL } = require("./lib/updater");

// Packaged, the page sits beside this file; in the repo it is one folder up.
const UI_DIR = fs.existsSync(path.join(__dirname, "ui")) ? path.join(__dirname, "ui") : path.join(__dirname, "..", "ui");
const Core = require(path.join(UI_DIR, "core.js"));

const APP_NAME = "IamDJK Stream Notes";
const START_HIDDEN = process.argv.includes("--hidden");
const STALE_SESSION_MS = 18 * 3600 * 1000;
const PIN_AFTER_OBS_MS = 20000;
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8"
};
// The page may load its own files and nothing else. It never talks to the network;
// the update check is made from this file, and only when he asks for it.
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'";
// What the page is allowed to ask for. OBS events and the Firebot key are the main process's business.
const PAGE_ACTIONS = new Set([
  "reminder/add", "reminder/toggle", "reminder/urgent", "reminder/edit", "reminder/remove", "reminder/restore", "reminder/clearDone",
  "check/toggle", "check/reset", "check/add", "check/rename", "check/remove", "check/move",
  "preset/select", "preset/add", "preset/rename", "preset/remove",
  "settings/set"
]);

let store = null;
let mainWin = null;
let quickWin = null;
let quickShownAt = 0;
let tray = null;
let obsWatch = null;
let firebot = null;
let updater = null;
let quitting = false;
let pinTimer = null;
let boundsTimer = null;
let registeredHotkey = null;

const status = {
  firebot: { state: "starting", port: null, error: null },
  hotkey: { ok: true },
  obs: { ok: true, error: null },
  update: { state: "idle", latest: null, progress: 0, error: null, canInstall: false, updated: false },
  version: app.getVersion()
};

function log(message) {
  console.log("[" + new Date().toISOString() + "] " + message);
}

app.setName(APP_NAME);
if (process.platform === "win32") app.setAppUserModelId("com.iamdjk.streamnotes");
if (process.env.DJK_DATA_DIR) app.setPath("userData", path.resolve(process.env.DJK_DATA_DIR));
// The ping for a mod's reminder has to play even though nobody clicked in the window.
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

protocol.registerSchemesAsPrivileged([{ scheme: "djk", privileges: { standard: true, secure: true } }]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => showMain());
  app.whenReady().then(boot).catch((error) => {
    log("Startup failed: " + (error && error.stack ? error.stack : error));
    app.exit(1);
  });
}

/* ---------- startup ---------- */
async function boot() {
  Menu.setApplicationMenu(null);
  servePage();
  // The page needs no camera, microphone, location or anything else a page can ask for.
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));

  store = createStore({ file: path.join(app.getPath("userData"), "notes.json"), core: Core, log });
  if (!store.state.settings.firebotKey) {
    store.dispatch({ type: "settings/set", key: "firebotKey", value: crypto.randomBytes(12).toString("base64url") });
  }
  store.on("change", onStateChange);
  createAppUpdater();

  wireIpc();
  createMainWindow();
  createTray();
  applyAutostart();
  registerHotkey();

  firebot = createFirebotListener({
    getKey: () => store.state.settings.firebotKey,
    onReminder: onChatReminder,
    log
  });
  await startListener();

  const names = process.env.DJK_OBS_NAMES
    ? process.env.DJK_OBS_NAMES.split(",").map((name) => name.trim()).filter(Boolean)
    : defaultNames();
  obsWatch = createObsWatch({
    names,
    onChange: onObsChange,
    onHealth: (ok, error) => {
      status.obs = { ok, error: ok ? null : (error && error.message) || "the program list could not be read" };
      if (!ok) log("OBS check failed: " + status.obs.error);
      pushStatus();
    },
    intervals: process.env.DJK_FAST_POLL ? { closed: 400, open: 400, confirm: 200 } : undefined
  });
  obsWatch.start();
}

function servePage() {
  protocol.handle("djk", async (request) => {
    let relative;
    try {
      relative = decodeURIComponent(new URL(request.url).pathname).replace(/^\/+/, "") || "index.html";
    } catch (_) {
      return new Response("Not found", { status: 404 });
    }
    const file = path.normalize(path.join(UI_DIR, relative));
    if (!file.startsWith(UI_DIR + path.sep)) return new Response("Not found", { status: 404 });
    try {
      const data = await fs.promises.readFile(file);
      return new Response(data, {
        headers: {
          "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
          "Content-Security-Policy": CSP,
          "X-Content-Type-Options": "nosniff"
        }
      });
    } catch (_) {
      return new Response("Not found", { status: 404 });
    }
  });
}

/* ---------- windows ---------- */
function windowStateFile() {
  return path.join(app.getPath("userData"), "window.json");
}

function savedBounds() {
  try {
    const saved = JSON.parse(fs.readFileSync(windowStateFile(), "utf8"));
    const width = Math.max(380, Math.min(1600, Number(saved.width) || 460));
    const height = Math.max(520, Math.min(1600, Number(saved.height) || 780));
    const x = Number(saved.x);
    const y = Number(saved.y);
    // Only reuse the spot if a screen is still there (he may have unplugged a monitor).
    const visible = Number.isFinite(x) && Number.isFinite(y) && screen.getAllDisplays().some((display) => {
      const area = display.workArea;
      return x + 80 > area.x && x < area.x + area.width - 80 && y >= area.y && y < area.y + area.height - 80;
    });
    return visible ? { x, y, width, height } : { width, height };
  } catch (_) {
    return { width: 460, height: 780 };
  }
}

function rememberBounds() {
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(() => {
    if (!mainWin || mainWin.isDestroyed() || mainWin.isMinimized()) return;
    try { fs.writeFileSync(windowStateFile(), JSON.stringify(mainWin.getBounds())); } catch (_) { /* not worth a fuss */ }
  }, 400);
}

function lockDown(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
}

function createMainWindow() {
  mainWin = new BrowserWindow(Object.assign(savedBounds(), {
    minWidth: 380,
    minHeight: 520,
    show: false,
    frame: false,
    backgroundColor: "#081424",
    title: APP_NAME,
    icon: path.join(__dirname, "build", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  }));
  lockDown(mainWin);
  applyWindowSettings();
  mainWin.loadURL("djk://app/index.html");
  mainWin.once("ready-to-show", () => { if (!START_HIDDEN) showMain(); });
  mainWin.on("close", (event) => {
    // The X hides to the tray. Quit lives in the tray menu.
    if (!quitting) {
      event.preventDefault();
      mainWin.hide();
    }
  });
  mainWin.on("resize", rememberBounds);
  mainWin.on("move", rememberBounds);
  mainWin.on("session-end", () => store.flush());
  if (process.env.DJK_DEVTOOLS) mainWin.webContents.openDevTools({ mode: "detach" });
}

function showMain() {
  if (!mainWin || mainWin.isDestroyed()) return;
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
}

function applyWindowSettings() {
  const settings = store.state.settings;
  [mainWin, quickWin].forEach((win) => {
    if (win && !win.isDestroyed()) win.setContentProtection(!!settings.hideFromCapture);
  });
  if (mainWin && !mainWin.isDestroyed() && !pinTimer) mainWin.setAlwaysOnTop(!!settings.alwaysOnTop);
}

/* OBS takes a few seconds to draw its own window. Hold ours on top for a
   moment so the checklist is not buried underneath it. */
function pinBriefly() {
  if (!mainWin || mainWin.isDestroyed()) return;
  mainWin.setAlwaysOnTop(true);
  clearTimeout(pinTimer);
  pinTimer = setTimeout(() => {
    pinTimer = null;
    if (mainWin && !mainWin.isDestroyed()) mainWin.setAlwaysOnTop(!!store.state.settings.alwaysOnTop);
  }, PIN_AFTER_OBS_MS);
}

function placeQuick() {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const size = quickWin.getBounds();
  quickWin.setPosition(area.x + area.width - size.width - 24, area.y + area.height - size.height - 24);
}

function revealQuick() {
  placeQuick();
  quickShownAt = Date.now();
  quickWin.show();
  quickWin.focus();
  quickWin.webContents.send("djk:quick-show");
}

function toggleQuick() {
  if (quickWin && !quickWin.isDestroyed()) {
    if (quickWin.isVisible()) quickWin.hide();
    else revealQuick();
    return;
  }
  quickWin = new BrowserWindow({
    width: 440,
    height: 176,
    show: false,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: "#081424",
    title: "Quick note",
    webPreferences: {
      preload: path.join(__dirname, "preload-quick.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  lockDown(quickWin);
  // Above borderless-fullscreen games too.
  quickWin.setAlwaysOnTop(true, "screen-saver");
  applyWindowSettings();
  quickWin.loadURL("djk://app/quick.html");
  quickWin.once("ready-to-show", revealQuick);
  quickWin.on("blur", () => {
    // Clicking back into the game puts the note box away. What he typed stays for next time.
    if (quickWin && !quickWin.isDestroyed() && Date.now() - quickShownAt > 400) quickWin.hide();
  });
  quickWin.on("closed", () => { quickWin = null; });
}

/* ---------- tray ---------- */
function createTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, "assets", "tray.png")));
  tray.on("click", showMain);
  updateTray();
}

function updateTray() {
  if (!tray) return;
  const settings = store.state.settings;
  const open = Core.openReminders(store.state).length;
  tray.setToolTip(APP_NAME + (open ? " (" + open + " open)" : ""));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open Stream Notes", click: showMain },
    { label: "Quick note\t" + settings.hotkey, click: toggleQuick },
    {
      label: "Pre-stream checklist",
      click: () => { showMain(); sendToPage("djk:event", { type: "view", view: "checklist" }); }
    },
    { type: "separator" },
    {
      label: "Start with Windows",
      type: "checkbox",
      checked: !!settings.autostart,
      click: (item) => store.dispatch({ type: "settings/set", key: "autostart", value: item.checked })
    },
    { label: "Check for updates", click: checkFromTray },
    { type: "separator" },
    { label: "Quit", click: quit }
  ]));
}

function quit() {
  quitting = true;
  app.quit();
}

/* ---------- updates ---------- */
function createAppUpdater() {
  // The end-to-end tests point the check at a pretend GitHub on this same PC. Nothing else is accepted.
  const testApi = /^http:\/\/127\.0\.0\.1:\d+\//.test(process.env.DJK_UPDATE_API || "") ? process.env.DJK_UPDATE_API : "";
  updater = createUpdater({
    current: app.getVersion(),
    fetch: (url, init) => net.fetch(url, init), // Chromium's network stack, so a Windows proxy setting is respected
    dir: path.join(app.getPath("temp"), "IamDJK-Stream-Notes-Update"),
    // Only a copy the installer put there can be replaced by the installer.
    canInstall: app.isPackaged && process.platform === "win32",
    updated: process.argv.includes("--updated"),
    apiUrl: testApi || undefined,
    downloadPrefix: testApi ? new URL(testApi).origin + "/" : undefined,
    launch: startInstaller,
    onChange: (view) => { status.update = view; pushStatus(); },
    log
  });
  status.update = updater.view;
  // The installer from the last update is still in the temp folder. It has finished by now.
  setTimeout(() => updater.tidy(), 60000).unref();
}

/* "--updated" tells the installer this is an update, not a first install: it
   waits for this app to close, leaves the notes alone and opens the app again. */
function startInstaller(file) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, ["--updated", "--force-run"], { detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
      setTimeout(quit, 600); // long enough for the page to say what is happening
    });
  });
}

function checkFromTray() {
  showMain();
  sendToPage("djk:event", { type: "view", view: "settings" });
  updater.check();
}

/* ---------- settings that reach outside the page ---------- */
function applyAutostart() {
  if (!app.isPackaged) return; // never register a development copy
  app.setLoginItemSettings({
    openAtLogin: !!store.state.settings.autostart,
    name: APP_NAME, // the uninstaller removes the startup entry by this name
    path: process.execPath,
    args: ["--hidden"]
  });
}

function registerHotkey() {
  const wanted = store.state.settings.hotkey;
  if (registeredHotkey) {
    globalShortcut.unregister(registeredHotkey);
    registeredHotkey = null;
  }
  let ok = false;
  try {
    ok = globalShortcut.register(wanted, toggleQuick);
  } catch (error) {
    log("Shortcut " + wanted + " was refused: " + error.message);
  }
  if (ok) registeredHotkey = wanted;
  else log("Shortcut " + wanted + " is taken by another program");
  status.hotkey = { ok };
  pushStatus();
}

async function startListener() {
  status.firebot = await firebot.start(store.state.settings.firebotPort);
  pushStatus();
}

/* ---------- state and events ---------- */
function sendToPage(channel, payload) {
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send(channel, payload);
}

function pushStatus() {
  sendToPage("djk:status", status);
}

function onStateChange(next, previous) {
  sendToPage("djk:state", next);
  const now = next.settings;
  const before = previous.settings;
  if (now.autostart !== before.autostart) applyAutostart();
  if (now.alwaysOnTop !== before.alwaysOnTop || now.hideFromCapture !== before.hideFromCapture) applyWindowSettings();
  if (now.hotkey !== before.hotkey) registerHotkey();
  if (now.firebotPort !== before.firebotPort) startListener();
  updateTray();
}

function onObsChange(running, info) {
  const state = store.state;
  if (running) {
    if (Core.isObsOpen(state)) {
      // The app restarted while OBS was up. If that session is recent, carry on quietly.
      if (info.first && Date.now() - state.session.startedAt < STALE_SESSION_MS) return;
      store.dispatch({ type: "obs/closed", at: state.session.startedAt + 1 });
    }
    log("OBS opened");
    store.dispatch({ type: "obs/opened" });
    sendToPage("djk:event", { type: "obs", open: true });
    if (store.state.settings.popOnObs) {
      showMain();
      pinBriefly();
    }
    return;
  }

  if (!Core.isObsOpen(state)) return;
  log("OBS closed");
  store.dispatch({ type: "obs/closed" });
  const leftOver = Core.openReminders(store.state).length;
  // "restarted": OBS is already open again, so the checklist follows straight away. No recap in between.
  const pop = !info.first && !info.restarted && store.state.settings.recapOnClose && leftOver > 0;
  const visible = mainWin && !mainWin.isDestroyed() && mainWin.isVisible();
  sendToPage("djk:event", { type: "obs", open: false, quiet: info.first || info.restarted || (!pop && !visible) });
  if (pop) showMain();
}

function onChatReminder({ text, from }) {
  const id = Core.uid("r");
  const saved = store.dispatch({ type: "reminder/add", id, source: "firebot", from, text });
  if (saved) {
    const reminder = store.state.reminders.find((r) => r.id === id);
    log("Chat reminder saved from " + reminder.from);
    sendToPage("djk:event", { type: "reminder-in", id, from: reminder.from, text: reminder.text });
  }
  return { saved };
}

/* A real request through the real listener, so "it works" means the whole path works. */
function sendTest() {
  return new Promise((resolve) => {
    if (status.firebot.state !== "listening") {
      resolve({ ok: false, error: status.firebot.error || "the listener is not running" });
      return;
    }
    const address = Core.firebotUrl(store.state.settings, false) +
      "&from=" + encodeURIComponent("Firebot test") +
      "&text=" + encodeURIComponent("Test reminder, sent " + new Date().toLocaleTimeString());
    const request = http.get(address, { timeout: 3000 }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => {
        try {
          const answer = JSON.parse(body);
          resolve(answer.ok ? { ok: true } : { ok: false, error: answer.error || "the listener said no" });
        } catch (_) {
          resolve({ ok: false, error: "another program answered on port " + store.state.settings.firebotPort });
        }
      });
    });
    request.on("timeout", () => request.destroy(new Error("no answer within 3 seconds")));
    request.on("error", (error) => resolve({ ok: false, error: error.message }));
  });
}

/* ---------- messages from the page ---------- */
function fromOurPage(event) {
  const frame = event.senderFrame;
  return !!frame && typeof frame.url === "string" && frame.url.startsWith("djk://app/");
}

function wireIpc() {
  ipcMain.handle("djk:getState", (event) => (fromOurPage(event) ? store.state : null));
  ipcMain.handle("djk:getStatus", (event) => (fromOurPage(event) ? status : null));
  ipcMain.handle("djk:sendTest", (event) => (fromOurPage(event) ? sendTest() : { ok: false, error: "not allowed" }));
  ipcMain.handle("djk:copy", (event, text) => {
    if (!fromOurPage(event)) return false;
    clipboard.writeText(String(text).slice(0, 50000));
    return true;
  });

  ipcMain.on("djk:dispatch", (event, action) => {
    if (!fromOurPage(event) || !action || typeof action !== "object" || !PAGE_ACTIONS.has(action.type)) return;
    if (action.type === "settings/set" && action.key === "firebotKey") return;
    if (action.type === "reminder/add") action = { type: action.type, id: action.id, text: action.text, urgent: action.urgent };
    store.dispatch(action);
  });

  ipcMain.on("djk:window", (event, name) => {
    if (!fromOurPage(event)) return;
    if (name === "minimize") mainWin.minimize();
    else if (name === "hide") mainWin.hide();
    else if (name === "quick") toggleQuick();
    else if (name === "dataFolder") shell.showItemInFolder(store.file);
  });

  ipcMain.on("djk:update", (event, name) => {
    if (!fromOurPage(event)) return;
    if (name === "check") updater.check();
    else if (name === "install") updater.install();
    else if (name === "cancel") updater.cancel();
    else if (name === "page") shell.openExternal(PAGE_URL);
  });

  ipcMain.on("djk:quick-save", (event, note) => {
    if (!fromOurPage(event) || !note || typeof note.text !== "string") return;
    store.dispatch({ type: "reminder/add", text: note.text, urgent: !!note.urgent });
  });
  ipcMain.on("djk:quick-close", (event) => {
    if (fromOurPage(event) && quickWin && !quickWin.isDestroyed()) quickWin.hide();
  });
}

/* ---------- shutdown ---------- */
app.on("window-all-closed", () => { /* stay in the tray */ });
app.on("before-quit", () => {
  quitting = true;
  if (obsWatch) obsWatch.stop();
  if (store) store.flush();
});
app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  if (firebot) firebot.stop();
});
