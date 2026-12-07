/* End-to-end check of the real desktop app.

   Starts the app, then does what a stream night does: a program with OBS's
   role starts, a "mod" sends a reminder over HTTP exactly as Firebot does,
   a note goes in through the quick-note window, the app is restarted
   mid-stream, and the program closes again.

     node test/app.smoke.js                       the app from source
     DJK_APP_EXE=<path to exe> node test/...      a packaged build
     DJK_SHOTS=<folder>                           also save screenshots

   On Linux there is no screen, so wrap it: xvfb-run -a node test/app.smoke.js
   Nothing here touches real notes: the app is pointed at a temp folder. */
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { spawn } = require("node:child_process");

const desktop = path.join(__dirname, "..", "desktop");
const { _electron } = require(path.join(desktop, "node_modules", "playwright-core"));

const isWindows = process.platform === "win32";
const FAKE_OBS = isWindows ? "djkfakeobs.exe" : "djkfakeobs";
const shots = process.env.DJK_SHOTS || "";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function get(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", (error) => resolve({ status: 0, body: error.code }));
  });
}

/* A pretend GitHub on this PC, so "Check for updates" can be pressed without
   the internet and without depending on what is published today. */
function fakeReleases() {
  const releases = { latest: "0.0.0", status: 200, asked: 0 };
  const server = http.createServer((req, res) => {
    if (req.url !== "/latest") { res.writeHead(404); res.end(); return; }
    releases.asked++;
    const name = "IamDJK-Stream-Notes-Setup-" + releases.latest + ".exe";
    res.writeHead(releases.status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      tag_name: "v" + releases.latest,
      assets: [{ name, size: 1000, browser_download_url: releases.origin + "/download/v" + releases.latest + "/" + name }]
    }));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      releases.origin = "http://127.0.0.1:" + server.address().port;
      releases.api = releases.origin + "/latest";
      releases.close = () => server.close();
      resolve(releases);
    });
  });
}

async function main() {
  const releases = await fakeReleases();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "djk-smoke-"));
  // A copy of Node under another name: a real, long-running program we can start and stop.
  const fakePath = path.join(dataDir, FAKE_OBS);
  fs.copyFileSync(process.execPath, fakePath);
  if (!isWindows) fs.chmodSync(fakePath, 0o755);
  const startFakeObs = () => spawn(fakePath, ["-e", "setTimeout(() => {}, 600000)"], { stdio: "ignore" });

  const env = Object.assign({}, process.env, { DJK_DATA_DIR: dataDir, DJK_OBS_NAMES: FAKE_OBS, DJK_FAST_POLL: "1", DJK_UPDATE_API: releases.api });
  const problems = [];
  const appLog = [];
  let step = "";
  const say = (text) => { step = text; console.log("  - " + text); };

  async function launch() {
    const exe = process.env.DJK_APP_EXE;
    const args = exe ? [] : [desktop];
    if (process.platform === "linux") args.push("--no-sandbox");
    const app = await _electron.launch({ executablePath: exe || require(path.join(desktop, "node_modules", "electron")), args, env });
    app.process().stdout.on("data", (data) => String(data).split(/\r?\n/).filter(Boolean).forEach((line) => appLog.push(line.replace(/^\[[^\]]+\] /, ""))));
    const page = await app.firstWindow();
    page.on("console", (message) => {
      if (message.type() === "error" || /Content Security Policy/i.test(message.text())) problems.push("console: " + message.text());
    });
    page.on("pageerror", (error) => problems.push("page error: " + error.message));
    await page.waitForFunction(() => document.body.classList.contains("desktop") && document.querySelector("#fb-text").textContent.includes("ready"), null, { timeout: 20000 });
    return { app, page };
  }

  async function quit(app) {
    const exited = new Promise((resolve) => app.process().once("exit", resolve));
    await app.evaluate(({ app: electronApp }) => { setTimeout(() => electronApp.quit(), 50); }).catch(() => {});
    await Promise.race([exited, wait(8000)]);
  }

  const mainWindow = (app) => app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.getTitle() !== "Quick note");
    return { visible: win.isVisible(), onTop: win.isAlwaysOnTop(), size: win.getSize() };
  });
  const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, name + ".png") }); };
  const readNotes = () => JSON.parse(fs.readFileSync(path.join(dataDir, "notes.json"), "utf8"));

  let obs = null;
  let running = null;
  try {
    say("the app starts with the page loaded and locked down");
    let { app, page } = await launch();
    running = app;
    assert.equal(page.url(), "djk://app/index.html");
    assert.equal(await page.isHidden("#bench"), true, "the test bench is preview-only");
    assert.deepEqual([await page.isHidden("#topbar"), await page.isHidden("#guide-view")], [true, true], "so are the top bar and the guide");
    assert.equal(await page.textContent("#status-title"), "OBS is closed");
    assert.equal(await page.textContent("#count-checklist"), "0/6");
    assert.equal(await page.evaluate(() => typeof require + "/" + typeof process), "undefined/undefined", "the page has no Node access");
    assert.equal(await page.evaluate(() => document.fonts.check('600 13px "Chakra Petch"')), true, "bundled fonts load");
    assert.equal((await mainWindow(app)).visible, true);
    assert.equal(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered("Alt+Shift+N")), true, "the quick-note shortcut is registered");

    say("a mod's !reminder arrives over HTTP, the way Firebot sends it");
    await wait(400);
    const key = readNotes().settings.firebotKey;
    assert.ok(key.length >= 12, "the app made itself a key");
    const address = "http://127.0.0.1:7472/reminder?key=" + encodeURIComponent(key);
    assert.equal((await get("http://127.0.0.1:7472/reminder?key=wrong&text=x")).status, 401);
    const sent = await get(address + "&from=kestrel_mod&text=" + encodeURIComponent("fix the shiny sound alert"));
    assert.deepEqual([sent.status, JSON.parse(sent.body)], [200, { ok: true, saved: true }]);
    await page.waitForSelector('.row .chip:has-text("Mod: kestrel_mod")', { timeout: 5000 });
    assert.equal(await page.textContent("#count-reminders"), "1");
    assert.match(await page.textContent("#fb-text"), /last from kestrel_mod/);

    say("hidden in the tray, the window comes back with the checklist when OBS starts");
    await page.click("#win-close");
    await wait(400);
    assert.equal((await mainWindow(app)).visible, false, "the X hides the window");
    obs = startFakeObs();
    await page.waitForFunction(() => document.querySelector("#obs-pill-text").textContent === "OBS open", null, { timeout: 15000 });
    await wait(400);
    assert.equal(await page.textContent("#status-title"), "0 of 6 ready");
    assert.equal(await page.isVisible("#view-checklist"), true);
    const popped = await mainWindow(app);
    assert.equal(popped.visible, true, "the window pops up");
    assert.equal(popped.onTop, true, "and stays on top while OBS loads");
    const checks = await page.locator(".check").all();
    await checks[0].click();
    await checks[1].click();
    await page.fill("#jot-input", "Typed in the real app");
    await page.press("#jot-input", "Enter");
    await page.waitForFunction(() => document.querySelector("#count-reminders").textContent === "2");
    assert.equal(await page.textContent("#count-checklist"), "2/6");
    await shot(page, "1-obs-open");

    say("the quick-note window opens, saves and gets out of the way");
    const quickOpened = app.waitForEvent("window");
    await page.evaluate(() => window.djkHost.windowAction("quick"));
    const quick = await quickOpened;
    await quick.waitForSelector("#quick-text");
    const quickState = await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.getTitle() === "Quick note");
      return { visible: win.isVisible(), onTop: win.isAlwaysOnTop(), size: win.getSize() };
    });
    assert.deepEqual(quickState, { visible: true, onTop: true, size: [440, 176] });
    await shot(quick, "2-quick-note");
    await quick.fill("#quick-text", "From the hotkey box");
    await quick.click(".flagbtn");
    await quick.press("#quick-text", "Enter");
    await page.waitForFunction(() => document.querySelector("#count-reminders").textContent === "3");
    await wait(800);
    assert.equal(await page.locator(".row.urgent").count(), 1);
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getTitle() === "Quick note").isVisible()), false);

    say("a second checklist preset is created, filled in and switched away from");
    await page.click("#tab-checklist");
    await page.click('button:has-text("New preset")');
    await page.fill("#preset-name", "Shiny hunt");
    await page.click('button:has-text("Create preset")');
    await page.waitForFunction(() => document.querySelector("#count-checklist").textContent === "0/6");
    assert.equal(await page.inputValue("#preset-rename"), "Shiny hunt", "the new preset opens in Edit list");
    await page.fill('input[aria-label="New checklist item"]', "Shiny counter reset?");
    await page.press('input[aria-label="New checklist item"]', "Enter");
    await page.waitForFunction(() => document.querySelector("#count-checklist").textContent === "0/7");
    // Retype a label and go straight to a button: the field saves and that one click still lands.
    await page.fill('input[aria-label="Checklist item 7"]', "Shiny counter at zero?");
    await page.click('button:has-text("Done editing")');
    await page.waitForSelector('button:has-text("Edit list")', { timeout: 3000 });
    assert.equal(await page.locator(".check").last().textContent(), "Shiny counter at zero?");
    assert.deepEqual(await page.locator(".presets .chipbtn[aria-pressed]").allTextContents(), ["Default", "Shiny hunt"]);
    assert.equal(await page.textContent("#status-eyebrow"), "Shiny hunt checklist");
    await shot(page, "2b-presets");
    await page.click('.presets .chipbtn:has-text("Default")');
    await page.waitForFunction(() => document.querySelector("#count-checklist").textContent === "2/6");

    say("Settings: the test button, a new shortcut and a new port all take effect");
    await page.click("#tab-settings");
    await page.click('button:has-text("Send a test reminder")');
    await page.waitForSelector('.toast:has-text("Test arrived")', { timeout: 5000 });
    await page.click('button:has-text("Change")');
    await page.keyboard.press("Alt+Shift+R");
    await page.waitForFunction(() => document.querySelector("kbd").textContent === "Alt+Shift+R");
    assert.deepEqual(
      await app.evaluate(({ globalShortcut }) => [globalShortcut.isRegistered("Alt+Shift+N"), globalShortcut.isRegistered("Alt+Shift+R")]),
      [false, true]
    );
    await page.fill("#fb-port", "7499");
    await page.locator("#fb-port").blur();
    await page.waitForFunction(() => document.querySelector(".statusline").textContent.includes("7499"), null, { timeout: 5000 });
    assert.equal((await get("http://127.0.0.1:7499/ping?key=" + encodeURIComponent(key))).status, 200);
    assert.equal((await get("http://127.0.0.1:7472/ping?key=" + encodeURIComponent(key))).status, 0, "the old port is closed");
    assert.match(await page.locator(".copyfield code").textContent(), /^http:\/\/127\.0\.0\.1:7499\/reminder\?key=.+&from=\$user&text=\$encodeForUrl\[\$arg\[all\]\]$/);
    await shot(page, "3-settings");

    say("Check for updates: newest, a failed check, then a newer version on offer");
    const version = require(path.join(desktop, "package.json")).version;
    const updateLine = () => page.locator("#update-card .statusline").textContent();
    assert.equal(await updateLine(), "Version " + version);
    assert.equal(releases.asked, 0, "nothing is checked until he asks");
    releases.latest = version;
    await page.click('#update-card button:has-text("Check for updates")');
    await page.waitForSelector('#update-card .statusline:has-text("is the newest")', { timeout: 10000 });
    assert.equal(await updateLine(), "Version " + version + " is the newest");
    releases.status = 500;
    await page.click('#update-card button:has-text("Check again")');
    await page.waitForSelector("#update-card .statusline.bad", { timeout: 10000 });
    assert.equal(await updateLine(), "Could not check for updates: GitHub answered with an error (500).");
    assert.equal(await page.isVisible('#update-card button:has-text("Open the download page")'), true);
    releases.status = 200;
    releases.latest = "99.0.0";
    await page.click('#update-card button:has-text("Try again")');
    await page.waitForSelector('#update-card .statusline:has-text("is out")', { timeout: 10000 });
    assert.equal(await updateLine(), "Version 99.0.0 is out");
    // A built copy can install the update itself; a copy run from source can only point at the download page.
    assert.equal(await page.locator("#update-card .btn.primary").textContent(), process.env.DJK_APP_EXE ? "Download and install" : "Open the download page");
    assert.equal(releases.asked, 3);
    await shot(page, "3b-update");

    say("quitting saves everything; restarting mid-stream keeps the ticks");
    await quit(app);
    const saved = readNotes();
    assert.equal(saved.reminders.length, 4);
    assert.equal(Object.keys(saved.checked).length, 2);
    assert.deepEqual(saved.presets.map((p) => [p.name, p.items.length]), [["Default", 6], ["Shiny hunt", 7]]);
    assert.equal(saved.session.endedAt, null);
    assert.deepEqual([saved.settings.hotkey, saved.settings.firebotPort], ["Alt+Shift+R", 7499]);
    ({ app, page } = await launch());
    running = app;
    await page.waitForFunction(() => document.querySelector("#obs-pill-text").textContent === "OBS open", null, { timeout: 15000 });
    await wait(800);
    assert.equal(await page.textContent("#status-title"), "2 of 6 ready");
    assert.equal(await page.isVisible("#view-reminders"), true, "no second pop-up of the checklist");
    assert.equal(await page.textContent("#count-reminders"), "4");
    assert.deepEqual((await page.evaluate(() => window.djkHost.getState())).presets.map((p) => p.name), ["Default", "Shiny hunt"], "presets survive a restart");

    say("OBS closed and reopened straight away is a new stream: fresh checklist, no recap in between");
    await page.click("#win-close");
    await wait(300);
    obs.kill();
    obs = startFakeObs();
    await page.waitForFunction(() => document.querySelector("#count-checklist").textContent === "0/6", null, { timeout: 15000 });
    await wait(400);
    assert.equal(await page.textContent("#status-title"), "0 of 6 ready");
    assert.equal(await page.isVisible("#view-checklist"), true);
    assert.equal(await page.isHidden("#recap"), true);
    assert.equal((await mainWindow(app)).visible, true, "the window comes back for the new stream");
    assert.equal(await page.textContent("#obs-pill-text"), "OBS open");

    say("when OBS closes, the recap lists what is still open");
    obs.kill();
    obs = null;
    await page.waitForSelector("#recap:not([hidden])", { timeout: 15000 });
    assert.equal(await page.textContent("#obs-pill-text"), "OBS closed");
    assert.equal(await page.locator("#recap .row").count(), 4);
    assert.match(await page.locator(".sheet-sub").textContent(), /4 reminders are still open/);
    await shot(page, "4-recap");
    await page.click("#recap-close");
    await page.click("#tab-reminders");
    await shot(page, "5-reminders");
    await quit(app);
    running = null;

    assert.deepEqual(problems, [], "no page errors and nothing blocked by the content policy");
    assert.deepEqual(
      appLog.filter((line) => /^(OBS|Chat)/.test(line)),
      ["Chat reminder saved from kestrel_mod", "OBS opened", "Chat reminder saved from Firebot test", "OBS closed", "OBS opened", "OBS closed"]
    );
    console.log("PASS: the app, the OBS watch and the Firebot link all work on " + process.platform);
  } catch (error) {
    console.error("FAILED at: " + step);
    console.error(error && error.stack ? error.stack : error);
    if (problems.length) console.error("Page problems:\n" + problems.join("\n"));
    if (appLog.length) console.error("App log:\n" + appLog.join("\n"));
    process.exitCode = 1;
  } finally {
    if (obs) obs.kill();
    if (running) await quit(running).catch(() => {});
    releases.close();
  }
}

main();
