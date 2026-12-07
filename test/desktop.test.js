/* The desktop app's three working parts, tested without Electron:
   the notes file, the OBS watcher and the Firebot listener (over a real socket). */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { spawn } = require("node:child_process");

const Core = require("../ui/core.js");
const { createStore } = require("../desktop/lib/store.js");
const { createObsWatch, parseTasklist, parsePs, listProcessNames, defaultNames } = require("../desktop/lib/obs-watch.js");
const { createFirebotListener, looksUnfilled } = require("../desktop/lib/firebot-listener.js");
const { createUpdater, parseVersion, isNewer, readRelease, API_URL, DOWNLOAD_PREFIX } = require("../desktop/lib/updater.js");

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "djk-test-"));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function call(port, pathAndQuery, { method = "GET", body, headers } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: pathAndQuery, method, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(text); } catch (_) { /* not json */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

/* ---------- notes file ---------- */
test("notes survive a restart", () => {
  const file = path.join(tempDir(), "notes.json");
  const first = createStore({ file, core: Core, saveDelay: 5 });
  assert.equal(first.dispatch({ type: "reminder/add", text: "fix the shiny alert" }), true);
  assert.equal(first.dispatch({ type: "reminder/add", text: "   " }), false, "nothing changed, nothing to save");
  first.flush();
  const second = createStore({ file, core: Core });
  assert.equal(second.state.reminders.length, 1);
  assert.equal(second.state.reminders[0].text, "fix the shiny alert");
  assert.ok(fs.existsSync(file.replace(".json", ".backup.json")), "a backup of the last good file is kept");
  assert.equal(fs.existsSync(file + ".tmp"), false, "no temp file left behind");
});

test("saves are batched and land on disk by themselves", async () => {
  const file = path.join(tempDir(), "notes.json");
  const store = createStore({ file, core: Core, saveDelay: 20 });
  let changes = 0;
  store.on("change", () => { changes += 1; });
  store.dispatch({ type: "reminder/add", text: "one" });
  store.dispatch({ type: "reminder/add", text: "two" });
  assert.equal(fs.existsSync(file), false, "not written yet");
  await wait(80);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).reminders.length, 2);
  assert.equal(changes, 2);
});

test("an unreadable notes file is set aside, not deleted", () => {
  const dir = tempDir();
  const file = path.join(dir, "notes.json");
  fs.writeFileSync(file, "{ this is not json");
  const messages = [];
  const store = createStore({ file, core: Core, log: (m) => messages.push(m) });
  assert.deepEqual(store.state.checklist.length, 6, "starts fresh");
  const parked = fs.readdirSync(dir).filter((name) => name.includes("unreadable"));
  assert.equal(parked.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, parked[0]), "utf8"), "{ this is not json");
  assert.equal(messages.length, 1);
});

/* ---------- OBS watcher ---------- */
test("tasklist and ps output are read correctly", () => {
  const tasklist = '"System Idle Process","0","Services","0","8 K"\r\n"obs64.exe","18244","Console","1","412,096 K"\r\n"Firebot.exe","9120","Console","1","201,332 K"\r\n';
  assert.deepEqual(parseTasklist(tasklist), [
    { name: "system idle process", pid: 0 }, { name: "obs64.exe", pid: 18244 }, { name: "firebot.exe", pid: 9120 }
  ]);
  assert.deepEqual(parseTasklist("INFO: No tasks are running which match the specified criteria.\r\n"), []);
  assert.deepEqual(parsePs("    1 systemd\n 4312 /usr/bin/obs\n  977 Web Content  \n\n"), [
    { name: "systemd", pid: 1 }, { name: "obs", pid: 4312 }, { name: "web content", pid: 977 }
  ]);
  assert.deepEqual(defaultNames("win32"), ["obs64.exe", "obs32.exe", "obs.exe"]);
});

test("the watcher reports open and close once each, and ignores a single blip", async () => {
  const answers = [[], [], ["obs64.exe"], ["OBS64.EXE".toLowerCase()], [], ["obs64.exe"], [], [], []];
  let step = 0;
  const events = [];
  const watch = createObsWatch({
    names: ["OBS64.exe"],
    list: async () => answers[Math.min(step++, answers.length - 1)],
    onChange: (running, info) => events.push([running, info.first]),
    intervals: { closed: 5, open: 5, confirm: 5 }
  });
  watch.start();
  await wait(150);
  watch.stop();
  assert.deepEqual(events, [[false, true], [true, false], [false, false]]);
});

test("OBS closed and reopened between two looks counts as a new opening", async () => {
  const obs = (pid) => [{ name: "explorer.exe", pid: 4 }, { name: "obs64.exe", pid }];
  // Open, still open, then a different OBS without ever seeing it gone; later one blip, same OBS; then gone and back as a new one.
  const answers = [[], obs(100), obs(100), obs(200), obs(200), [], obs(200), [], obs(300), obs(300)];
  let step = 0;
  const events = [];
  const watch = createObsWatch({
    names: ["obs64.exe"],
    list: async () => answers[Math.min(step++, answers.length - 1)],
    onChange: (running, info) => events.push([running, !!info.restarted]),
    intervals: { closed: 5, open: 5, confirm: 5 }
  });
  watch.start();
  await wait(150);
  watch.stop();
  assert.deepEqual(events, [
    [false, false], [true, false],   // opened
    [false, true], [true, true],     // 100 became 200: closed and opened again
    [false, true], [true, true]      // one empty look, then 300: also a new OBS
  ]);
});

test("a second OBS beside the first is not a restart", async () => {
  const answers = [
    [{ name: "obs64.exe", pid: 100 }],
    [{ name: "obs64.exe", pid: 100 }, { name: "obs64.exe", pid: 200 }],
    [{ name: "obs64.exe", pid: 200 }],
    [{ name: "obs64.exe", pid: 200 }]
  ];
  let step = 0;
  const events = [];
  const watch = createObsWatch({
    names: ["obs64.exe"],
    list: async () => answers[Math.min(step++, answers.length - 1)],
    onChange: (running, info) => events.push([running, !!info.restarted]),
    intervals: { closed: 5, open: 5, confirm: 5 }
  });
  watch.start();
  await wait(80);
  watch.stop();
  assert.deepEqual(events, [[true, false]]);
});

test("OBS already running at startup is flagged as such", async () => {
  const events = [];
  const watch = createObsWatch({
    names: ["obs64.exe"],
    list: async () => ["obs64.exe"],
    onChange: (running, info) => events.push([running, info.first]),
    intervals: { closed: 5, open: 5, confirm: 5 }
  });
  watch.start();
  await wait(40);
  watch.stop();
  assert.deepEqual(events, [[true, true]]);
});

test("a failing program list is reported, and recovery is too", async () => {
  let fail = true;
  const health = [];
  const events = [];
  const watch = createObsWatch({
    names: ["obs64.exe"],
    list: async () => { if (fail) throw new Error("tasklist missing"); return []; },
    onChange: (running) => events.push(running),
    onHealth: (ok, error) => health.push([ok, error && error.message]),
    intervals: { closed: 5, open: 5, confirm: 5 }
  });
  watch.start();
  await wait(30);
  fail = false;
  await wait(40);
  watch.stop();
  assert.deepEqual(health, [[false, "tasklist missing"], [true, null]]);
  assert.deepEqual(events, [false]);
});

test("the real program list contains this very test run", async () => {
  // On Windows this goes through tasklist, the same call that looks for obs64.exe.
  const names = await listProcessNames();
  assert.ok(names.length > 5, "a real list of programs came back");
  assert.ok(names.includes(path.basename(process.execPath).toLowerCase()), "node itself is in it");
});

test("a real process is seen starting and stopping", { skip: process.platform === "win32" }, async () => {
  const dir = tempDir();
  const fake = path.join(dir, "djkfakeobs");
  fs.copyFileSync("/bin/sleep", fake);
  fs.chmodSync(fake, 0o755);
  assert.equal((await listProcessNames()).includes("djkfakeobs"), false);
  const events = [];
  const watch = createObsWatch({
    names: ["djkfakeobs"],
    onChange: (running, info) => events.push([running, info.first]),
    intervals: { closed: 60, open: 60, confirm: 40 }
  });
  watch.start();
  await wait(200);
  const child = spawn(fake, ["30"], { stdio: "ignore" });
  await wait(500);
  assert.equal(watch.running, true);
  child.kill("SIGKILL");
  await wait(700);
  watch.stop();
  assert.deepEqual(events, [[false, true], [true, false], [false, false]]);
});

test("a real process closed and started again straight away is seen as a restart", { skip: process.platform === "win32" }, async () => {
  const dir = tempDir();
  const fake = path.join(dir, "djkfakeobs2");
  fs.copyFileSync("/bin/sleep", fake);
  fs.chmodSync(fake, 0o755);
  const events = [];
  const watch = createObsWatch({
    names: ["djkfakeobs2"],
    onChange: (running, info) => events.push([running, !!info.restarted]),
    // Looks only every 400 ms while "OBS" is open, so the swap below happens between two looks.
    intervals: { closed: 40, open: 400, confirm: 40 }
  });
  watch.start();
  await wait(200);
  const first = spawn(fake, ["30"], { stdio: "ignore" });
  await wait(300);
  assert.equal(watch.running, true);
  first.kill("SIGKILL");
  const second = spawn(fake, ["30"], { stdio: "ignore" });
  await wait(900);
  watch.stop();
  second.kill("SIGKILL");
  assert.deepEqual(events, [[false, false], [true, false], [false, true], [true, true]]);
});

/* ---------- Firebot listener ---------- */
async function listener(options = {}) {
  const got = [];
  const fb = createFirebotListener(Object.assign({
    getKey: () => "s3cret-key",
    onReminder: (r) => { got.push(r); return { saved: true }; }
  }, options));
  const status = await fb.start(0); // 0 = any free port
  return { fb, got, port: status.port, status };
}

test("the Firebot address saves a reminder with the mod's name", async () => {
  const { fb, got, port, status } = await listener();
  assert.equal(status.state, "listening");
  const res = await call(port, "/reminder?key=s3cret-key&from=kestrel_mod&text=" + encodeURIComponent("fix the shiny sound alert & the !discord link"));
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { ok: true, saved: true });
  assert.deepEqual(got, [{ text: "fix the shiny sound alert & the !discord link", from: "kestrel_mod" }]);
  await fb.stop();
});

test("a wrong or missing key is turned away", async () => {
  const { fb, got, port } = await listener();
  assert.equal((await call(port, "/reminder?text=hello")).status, 401);
  assert.equal((await call(port, "/reminder?key=nope&text=hello")).status, 401);
  assert.equal((await call(port, "/reminder?key=s3cret-ke&text=hello")).status, 401);
  assert.equal((await call(port, "/ping?key=s3cret-key")).json.ok, true);
  assert.equal(got.length, 0);
  await fb.stop();
});

test("bad requests get a useful answer and save nothing", async () => {
  const { fb, got, port } = await listener();
  assert.equal((await call(port, "/elsewhere?key=s3cret-key")).status, 404);
  assert.equal((await call(port, "/reminder?key=s3cret-key&text=x", { method: "DELETE" })).status, 405);
  assert.equal((await call(port, "/reminder?key=s3cret-key&text=%20")).status, 400);
  const unfilled = await call(port, "/reminder?key=s3cret-key&text=" + encodeURIComponent("$encodeForUrl[$arg[all]]"));
  assert.equal(unfilled.status, 400);
  assert.match(unfilled.json.error, /\$vars/);
  assert.equal(got.length, 0);
  assert.equal(looksUnfilled("$arg[all]"), true);
  assert.equal(looksUnfilled("$5 for the first sub"), false);
  await fb.stop();
});

test("POST works with JSON, form and plain text bodies", async () => {
  const { fb, got, port } = await listener();
  const q = "/reminder?key=s3cret-key";
  await call(port, q, { method: "POST", body: JSON.stringify({ text: 'say "hi" to chat', from: "mod_a" }), headers: { "Content-Type": "application/json" } });
  await call(port, q, { method: "POST", body: "text=clip+that&from=mod_b", headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  await call(port, q + "&from=mod_c", { method: "POST", body: "plain words", headers: { "Content-Type": "text/plain" } });
  const tooLong = await call(port, q, { method: "POST", body: "x".repeat(6000), headers: { "Content-Type": "text/plain" } }).catch(() => ({ status: 413 }));
  assert.equal(tooLong.status, 413);
  assert.deepEqual(got, [
    { text: 'say "hi" to chat', from: "mod_a" },
    { text: "clip that", from: "mod_b" },
    { text: "plain words", from: "mod_c" }
  ]);
  await fb.stop();
});

test("a runaway command is rate limited", async () => {
  const { fb, got, port } = await listener({ maxPerMinute: 3 });
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await call(port, "/reminder?key=s3cret-key&text=note" + i)).status);
  assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  assert.equal(got.length, 3);
  await fb.stop();
});

test("a busy port is reported instead of crashing, and another port works", async () => {
  const blocker = http.createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => blocker.once("listening", resolve));
  const busy = blocker.address().port;
  const fb = createFirebotListener({ getKey: () => "k", onReminder: () => ({ saved: true }) });
  const failed = await fb.start(busy);
  assert.equal(failed.state, "error");
  assert.match(failed.error, /already used/);
  const moved = await fb.start(0);
  assert.equal(moved.state, "listening");
  assert.equal((await call(moved.port, "/ping?key=k")).status, 200);
  await fb.stop();
  blocker.close();
});

test("the listener is not reachable from other machines", async () => {
  const { fb, port } = await listener();
  const addresses = Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === "IPv4" && !a.internal);
  if (!addresses.length) { await fb.stop(); return; }
  const outcome = await new Promise((resolve) => {
    const req = http.get({ host: addresses[0].address, port, path: "/ping?key=s3cret-key", timeout: 1500 }, () => resolve("answered"));
    req.on("error", () => resolve("refused"));
    req.on("timeout", () => { req.destroy(); resolve("refused"); });
  });
  assert.equal(outcome, "refused");
  await fb.stop();
});

test("the full path: Firebot's address into the store, as the app wires it", async () => {
  const file = path.join(tempDir(), "notes.json");
  const store = createStore({ file, core: Core, saveDelay: 5 });
  store.dispatch({ type: "settings/set", key: "firebotKey", value: "abcDEF123_-x" });
  const fb = createFirebotListener({
    getKey: () => store.state.settings.firebotKey,
    onReminder: ({ text, from }) => ({ saved: store.dispatch({ type: "reminder/add", source: "firebot", from, text }) })
  });
  const { port } = await fb.start(0);
  // Exactly what Firebot sends once it has filled in $user and $encodeForUrl[$arg[all]].
  const address = Core.firebotUrl(Object.assign({}, store.state.settings, { firebotPort: port }), true)
    .replace("$user", "kestrel_mod")
    .replace("$encodeForUrl[$arg[all]]", encodeURIComponent("update the !socials command <3"));
  const url = new URL(address);
  const first = await call(port, url.pathname + url.search);
  const again = await call(port, url.pathname + url.search);
  assert.deepEqual(first.json, { ok: true, saved: true });
  assert.deepEqual(again.json, { ok: true, saved: false }, "the same message twice is saved once");
  assert.equal(store.state.reminders.length, 1);
  assert.equal(store.state.reminders[0].from, "kestrel_mod");
  assert.equal(store.state.reminders[0].text, "update the !socials command <3");
  assert.equal(store.state.reminders[0].source, "firebot");
  await fb.stop();
});

/* ---------- updates ---------- */
/* A pretend GitHub on this PC: one "latest release" answer and one installer file. */
function fakeGitHub() {
  const state = { status: 200, release: null, body: null, file: Buffer.alloc(0), slow: false, hits: [] };
  const server = http.createServer((req, res) => {
    state.hits.push(req.url);
    if (req.url === "/latest") {
      res.writeHead(state.status, { "Content-Type": "application/json" });
      res.end(state.body !== null ? state.body : JSON.stringify(state.release));
      return;
    }
    if (req.url.startsWith("/download/")) {
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": state.file.length });
      if (!state.slow) { res.end(state.file); return; }
      // Half now, the rest never: a download that stalls.
      res.write(state.file.subarray(0, Math.floor(state.file.length / 2)));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const origin = "http://127.0.0.1:" + server.address().port;
      state.origin = origin;
      state.api = origin + "/latest";
      state.prefix = origin + "/download/";
      state.publish = (version, file, extra) => {
        const hash = require("node:crypto").createHash("sha256").update(file).digest("hex");
        state.file = file;
        state.release = {
          tag_name: "v" + version,
          assets: [Object.assign({
            name: "IamDJK-Stream-Notes-Setup-" + version + ".exe",
            size: file.length,
            digest: "sha256:" + hash,
            browser_download_url: state.prefix + "v" + version + "/IamDJK-Stream-Notes-Setup-" + version + ".exe"
          }, extra)]
        };
      };
      state.close = () => new Promise((done) => { server.closeAllConnections(); server.close(done); });
      resolve(state);
    });
  });
}

function makeUpdater(github, more) {
  const seen = [];
  const launched = [];
  const dir = path.join(tempDir(), "update");
  const updater = createUpdater(Object.assign({
    current: "0.2.0",
    fetch,
    dir,
    canInstall: true,
    apiUrl: github.api,
    downloadPrefix: github.prefix,
    launch: (file) => { launched.push({ file, bytes: fs.readFileSync(file) }); },
    onChange: (view) => seen.push(view)
  }, more));
  return { updater, seen, launched, leftBehind: () => (fs.existsSync(dir) ? fs.readdirSync(dir) : []) };
}

test("version numbers compare as numbers, not as text", () => {
  assert.deepEqual(parseVersion("v1.4.0"), [1, 4, 0]);
  assert.deepEqual(parseVersion("0.10.2"), [0, 10, 2]);
  assert.equal(parseVersion("1.4"), null);
  assert.equal(parseVersion("v1.4.0-beta"), null);
  assert.equal(parseVersion(undefined), null);
  assert.equal(isNewer("0.10.0", "0.9.9"), true, "ten is more than nine");
  assert.equal(isNewer("v0.2.1", "0.2.0"), true);
  assert.equal(isNewer("1.0.0", "0.9.9"), true);
  assert.equal(isNewer("0.2.0", "0.2.0"), false);
  assert.equal(isNewer("0.1.9", "0.2.0"), false);
  assert.equal(isNewer("nonsense", "0.2.0"), false);
});

test("only this app's own installer, from this repo's downloads, is accepted", () => {
  const prefix = DOWNLOAD_PREFIX;
  assert.equal(prefix, "https://github.com/Dark-Sanity/iamdjk-stream-notes/releases/download/");
  assert.equal(API_URL, "https://api.github.com/repos/Dark-Sanity/iamdjk-stream-notes/releases/latest");
  const good = {
    name: "IamDJK-Stream-Notes-Setup-0.3.0.exe",
    size: 1234,
    digest: "sha256:" + "ab".repeat(32),
    browser_download_url: prefix + "v0.3.0/IamDJK-Stream-Notes-Setup-0.3.0.exe"
  };
  assert.deepEqual(readRelease({ tag_name: "v0.3.0", assets: [{ name: "notes.txt" }, good] }, prefix), {
    version: "0.3.0", name: good.name, url: good.browser_download_url, size: 1234, sha256: "ab".repeat(32)
  });
  // No digest on the release: the size is still checked.
  assert.equal(readRelease({ tag_name: "v0.3.0", assets: [Object.assign({}, good, { digest: null })] }, prefix).sha256, "");
  const refused = [
    { tag_name: "v0.3.0", assets: [Object.assign({}, good, { browser_download_url: "https://example.com/IamDJK-Stream-Notes-Setup-0.3.0.exe" })] },
    { tag_name: "v0.3.0", assets: [Object.assign({}, good, { name: "IamDJK-Stream-Notes-Setup-0.4.0.exe" })] },
    { tag_name: "v0.3.0", assets: [Object.assign({}, good, { name: "..\\evil.exe" })] },
    { tag_name: "v0.3.0", assets: [] },
    { tag_name: "v0.3.0" }
  ];
  refused.forEach((json) => assert.throws(() => readRelease(json, prefix), /installer is not there yet/));
  [null, "text", {}, { tag_name: "latest" }].forEach((json) => assert.throws(() => readRelease(json, prefix), /could not be read/));
});

test("a check says newest, newer, or plainly what went wrong", async () => {
  const github = await fakeGitHub();
  try {
    const { updater, seen } = makeUpdater(github);
    assert.equal(updater.view.state, "idle");

    github.publish("0.2.0", Buffer.from("same"));
    await updater.check();
    assert.deepEqual(seen.map((v) => v.state), ["checking", "current"]);
    assert.equal(updater.view.latest, "0.2.0");

    github.publish("0.1.0", Buffer.from("older"));
    await updater.check();
    assert.equal(updater.view.state, "current", "an older release is not an update");

    github.publish("0.3.0", Buffer.from("newer"));
    await updater.check();
    assert.deepEqual([updater.view.state, updater.view.latest, updater.view.error], ["available", "0.3.0", null]);

    github.release.assets = [];
    await updater.check();
    assert.deepEqual([updater.view.state, updater.view.error], ["error", "Could not check for updates: version 0.3.0 is out, but its installer is not there yet."]);

    github.status = 404;
    await updater.check();
    assert.equal(updater.view.error, "Could not check for updates: no published version was found.");
    github.status = 403;
    await updater.check();
    assert.equal(updater.view.error, "Could not check for updates: GitHub is busy. Try again in a few minutes.");
    github.status = 500;
    await updater.check();
    assert.equal(updater.view.error, "Could not check for updates: GitHub answered with an error (500).");
    github.status = 200;
    github.body = "<html>not json</html>";
    await updater.check();
    assert.equal(updater.view.error, "Could not check for updates: GitHub's answer could not be read.");
    assert.equal(updater.view.latest, null);

    // After an error, installing is not on offer.
    await updater.install();
    assert.equal(updater.view.state, "error");
  } finally {
    await github.close();
  }

  // Nothing listening at all: no internet.
  const offline = makeUpdater({ api: github.api, prefix: github.prefix });
  await offline.updater.check();
  assert.equal(offline.updater.view.error, "Could not check for updates: GitHub could not be reached. Check the internet connection.");
});

test("an update is downloaded, checked against the release and handed to the installer", async () => {
  const github = await fakeGitHub();
  try {
    const installer = require("node:crypto").randomBytes(300000);
    github.publish("0.3.0", installer);
    const { updater, seen, launched } = makeUpdater(github);

    await updater.install();
    assert.deepEqual([updater.view.state, launched.length], ["idle", 0], "nothing to install before a check");

    await updater.check();
    await updater.install();
    assert.equal(launched.length, 1);
    assert.equal(path.basename(launched[0].file), "IamDJK-Stream-Notes-Setup-0.3.0.exe");
    assert.equal(launched[0].bytes.equals(installer), true, "the file on disk is the release's installer, byte for byte");
    assert.equal(updater.view.state, "installing");
    const states = seen.map((v) => v.state).filter((s, i, all) => s !== all[i - 1]);
    assert.deepEqual(states, ["checking", "available", "downloading", "installing"]);
    const progress = seen.filter((v) => v.state === "downloading").map((v) => v.progress);
    assert.equal(progress[0], 0);
    assert.equal(progress[progress.length - 1], 100);
    assert.deepEqual(progress, progress.slice().sort((a, b) => a - b), "progress only goes up");
  } finally {
    await github.close();
  }
});

test("a damaged or swapped download is thrown away, not run", async () => {
  const github = await fakeGitHub();
  try {
    const installer = Buffer.from("the real installer, as published");
    const cases = [
      ["different bytes, same length", () => { github.publish("0.3.0", installer); github.file = Buffer.from("an impostor of the very same len"); }],
      ["shorter than the release says", () => { github.publish("0.3.0", installer); github.file = installer.subarray(0, 10); }],
      ["longer than the release says", () => { github.publish("0.3.0", installer); github.file = Buffer.concat([installer, installer]); }],
      ["no digest on the release, wrong length", () => { github.publish("0.3.0", installer, { digest: null }); github.file = installer.subarray(0, 10); }]
    ];
    for (const [name, arrange] of cases) {
      arrange();
      const { updater, launched, leftBehind } = makeUpdater(github);
      await updater.check();
      await updater.install();
      assert.equal(launched.length, 0, name + ": the installer is not started");
      assert.deepEqual(leftBehind(), [], name + ": the bad file is deleted");
      assert.equal(updater.view.state, "error", name);
      assert.match(updater.view.error, /^Could not download the update: the download (did not arrive in one piece|was bigger than it should be|was cut off)\.$/, name);
    }

    // The installer cannot be started (antivirus, a locked temp folder): say so and point at the download page.
    github.publish("0.3.0", installer);
    const blocked = makeUpdater(github, { launch: () => { throw new Error("spawn EACCES"); } });
    await blocked.updater.check();
    await blocked.updater.install();
    assert.deepEqual([blocked.updater.view.state, blocked.updater.view.error], ["error", "The installer could not be started. Use the download page instead."]);

    // A copy that the installer did not put there never downloads anything.
    const portable = makeUpdater(github, { canInstall: false });
    await portable.updater.check();
    const before = github.hits.length;
    await portable.updater.install();
    assert.deepEqual([portable.updater.view.state, portable.updater.view.canInstall, github.hits.length], ["available", false, before]);
  } finally {
    await github.close();
  }
});

test("a download can be cancelled, and one that stalls gives up", async () => {
  const github = await fakeGitHub();
  try {
    github.publish("0.3.0", require("node:crypto").randomBytes(200000));
    github.slow = true;

    const first = makeUpdater(github);
    await first.updater.check();
    const running = first.updater.install();
    while (!first.seen.some((v) => v.state === "downloading" && v.progress > 0)) await wait(10);
    first.updater.cancel();
    await running;
    assert.deepEqual([first.updater.view.state, first.updater.view.progress, first.launched.length], ["available", 0, 0]);
    assert.deepEqual(first.leftBehind(), [], "the half-downloaded file is deleted");

    const second = makeUpdater(github, { stallMs: 150 });
    await second.updater.check();
    await second.updater.install();
    assert.deepEqual([second.updater.view.state, second.updater.view.error, second.launched.length],
      ["error", "Could not download the update: the download stopped part-way.", 0]);
  } finally {
    await github.close();
  }
});
