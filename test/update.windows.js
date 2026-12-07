/* The update, for real, on Windows.

   Installs the app from its installer, starts the installed copy, and points
   its update check at a pretend release page on this PC that offers a second
   installer with a higher version number. Then it presses "Download and
   install" and waits for the app to come back by itself, checks that it is the
   new version, and that the note written before the update is still there.

     DJK_INSTALLER=<installer for this version>
     DJK_NEXT_INSTALLER=<installer built with a higher version number>
     DJK_SHOTS=<folder>            also save screenshots
     node test/update.windows.js

   This installs the app for the current Windows user and uses that user's
   real notes folder. It is for the build machine. It refuses to run anywhere
   else unless DJK_UPDATE_TEST=yes is set. */
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");
const { spawn, execFileSync } = require("node:child_process");

const desktop = path.join(__dirname, "..", "desktop");
const { _electron } = require(path.join(desktop, "node_modules", "playwright-core"));

const EXE_NAME = "IamDJK Stream Notes.exe";
const shots = process.env.DJK_SHOTS || "";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function run(file, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: "ignore" });
    child.once("error", reject);
    child.once("exit", resolve);
  });
}

function powershell(command) {
  // Errors are expected while the installer is mid-swap; callers handle them, so keep them out of the log.
  return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

function installedExe() {
  const programs = path.join(process.env.LOCALAPPDATA, "Programs");
  if (!fs.existsSync(programs)) return null;
  for (const folder of fs.readdirSync(programs)) {
    const exe = path.join(programs, folder, EXE_NAME);
    if (fs.existsSync(exe)) return exe;
  }
  return null;
}

/* What Windows itself says is installed: the version in "Installed apps". */
function installedVersion() {
  return powershell(
    "Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | " +
    "Where-Object { $_.DisplayName -like 'IamDJK Stream Notes*' } | ForEach-Object { $_.DisplayVersion }"
  );
}

function fileVersion(exe) {
  try {
    return powershell("(Get-Item -LiteralPath '" + exe.replace(/'/g, "''") + "').VersionInfo.ProductVersion");
  } catch (_) {
    return ""; // mid-install the file can be missing or locked for a moment
  }
}

function appIsRunning() {
  return execFileSync("tasklist", ["/FI", "IMAGENAME eq " + EXE_NAME, "/FO", "CSV", "/NH"], { encoding: "utf8" }).includes(EXE_NAME);
}

function stopApp() {
  try { execFileSync("taskkill", ["/F", "/IM", EXE_NAME], { stdio: "ignore" }); } catch (_) { /* not running */ }
}

function ping(port, key) {
  return new Promise((resolve) => {
    const req = http.get("http://127.0.0.1:" + port + "/ping?key=" + encodeURIComponent(key), (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", () => resolve(0));
  });
}

/* The pretend release page: "latest" is the second installer. */
function serveRelease(file, version) {
  const name = path.basename(file);
  const size = fs.statSync(file).size;
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const release = { downloads: 0 };
  const server = http.createServer((req, res) => {
    if (req.url === "/latest") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        tag_name: "v" + version,
        assets: [{ name, size, digest: "sha256:" + sha256, browser_download_url: release.origin + "/download/v" + version + "/" + name }]
      }));
      return;
    }
    if (req.url === "/download/v" + version + "/" + name) {
      release.downloads++;
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": size });
      fs.createReadStream(file).pipe(res);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      release.origin = "http://127.0.0.1:" + server.address().port;
      release.api = release.origin + "/latest";
      release.close = () => { server.closeAllConnections(); server.close(); };
      resolve(release);
    });
  });
}

async function main() {
  if (process.platform !== "win32") throw new Error("This test installs a Windows program. Run it on Windows.");
  if (process.env.CI !== "true" && process.env.DJK_UPDATE_TEST !== "yes") {
    throw new Error("This test installs the app and uses the real notes folder. Set DJK_UPDATE_TEST=yes to run it on this PC.");
  }
  const installer = process.env.DJK_INSTALLER;
  const nextInstaller = process.env.DJK_NEXT_INSTALLER;
  assert.ok(installer && fs.existsSync(installer), "DJK_INSTALLER must point at this version's installer");
  assert.ok(nextInstaller && fs.existsSync(nextInstaller), "DJK_NEXT_INSTALLER must point at an installer with a higher version");
  const thisVersion = require(path.join(desktop, "package.json")).version;
  const nextVersion = /Setup-(\d+\.\d+\.\d+)\.exe$/.exec(path.basename(nextInstaller))[1];
  assert.notEqual(nextVersion, thisVersion);
  const notesFile = path.join(process.env.APPDATA, "IamDJK Stream Notes", "notes.json");

  let step = "";
  const say = (text) => { step = text; console.log("  - " + text); };
  const appLog = [];
  let release = null;
  try {
    say("the installer puts version " + thisVersion + " on this PC");
    stopApp();
    assert.equal(await run(installer, ["/S"]), 0, "the installer finished without an error");
    const exe = installedExe();
    assert.ok(exe, "the app is in the user's Programs folder");
    assert.equal(installedVersion(), thisVersion);
    console.log("      installed at " + exe);

    say("the installed app starts and takes a note");
    stopApp();
    release = await serveRelease(nextInstaller, nextVersion);
    const app = await _electron.launch({ executablePath: exe, args: [], env: Object.assign({}, process.env, { DJK_UPDATE_API: release.api }) });
    app.process().stdout.on("data", (data) => String(data).split(/\r?\n/).filter(Boolean).forEach((line) => appLog.push(line)));
    const closed = new Promise((resolve) => app.process().once("exit", resolve));
    const page = await app.firstWindow();
    await page.waitForFunction(() => document.body.classList.contains("desktop") && document.querySelector("#fb-text").textContent.includes("ready"), null, { timeout: 30000 });
    await page.fill("#jot-input", "Written before the update");
    await page.press("#jot-input", "Enter");
    await page.waitForFunction(() => document.querySelector("#count-reminders").textContent === "1");
    await wait(600);
    const before = JSON.parse(fs.readFileSync(notesFile, "utf8"));
    assert.equal(before.reminders[0].text, "Written before the update");
    const key = before.settings.firebotKey;
    const port = before.settings.firebotPort;
    assert.equal(await ping(port, key), 200);

    say("Check for updates finds version " + nextVersion);
    await page.click("#tab-settings");
    assert.equal(await page.locator("#update-card .statusline").textContent(), "Version " + thisVersion);
    await page.click('#update-card button:has-text("Check for updates")');
    await page.waitForSelector('#update-card .statusline:has-text("is out")', { timeout: 15000 });
    assert.equal(await page.locator("#update-card .statusline").textContent(), "Version " + nextVersion + " is out");
    if (shots) await page.screenshot({ path: path.join(shots, "6-update-found.png") });

    say("Download and install: the app fetches the installer, starts it and closes");
    await page.click('#update-card button:has-text("Download and install")').catch(() => {});
    const closedInTime = await Promise.race([closed.then(() => true), wait(120000).then(() => false)]);
    assert.equal(closedInTime, true, "the app closed itself to let the installer work");
    assert.equal(release.downloads, 1, "the installer was downloaded once");

    say("the installer swaps in version " + nextVersion + " and opens the app again");
    const deadline = Date.now() + 240000;
    let seen = {};
    for (;;) {
      seen = { installed: installedVersion(), file: fileVersion(exe), running: appIsRunning(), listening: await ping(port, key) };
      if (seen.installed === nextVersion && seen.file.startsWith(nextVersion) && seen.running && seen.listening === 200) break;
      if (Date.now() > deadline) break;
      await wait(2000);
    }
    console.log("      " + JSON.stringify(seen));
    assert.equal(seen.installed, nextVersion, "Windows lists the new version as installed");
    assert.ok(seen.file.startsWith(nextVersion), "the program file is the new version");
    assert.equal(seen.running, true, "the app is running again without anyone starting it");
    assert.equal(seen.listening, 200, "and it answers Firebot's address with the same key as before");

    say("the note from before the update is still there");
    const after = JSON.parse(fs.readFileSync(notesFile, "utf8"));
    assert.equal(after.reminders.length, 1);
    assert.equal(after.reminders[0].text, "Written before the update");
    assert.equal(after.settings.firebotKey, key);

    console.log("PASS: version " + thisVersion + " updated itself to " + nextVersion + " and kept its notes");
  } catch (error) {
    console.error("FAILED at: " + step);
    console.error(error && error.stack ? error.stack : error);
    if (appLog.length) console.error("App log:\n" + appLog.join("\n"));
    process.exitCode = 1;
  } finally {
    if (release) release.close();
    stopApp();
  }
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
}).finally(() => {
  // Nothing this test started should keep it waiting.
  setTimeout(() => process.exit(process.exitCode || 0), 500);
});
