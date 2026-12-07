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
  assert.deepEqual(parseTasklist(tasklist), ["system idle process", "obs64.exe", "firebot.exe"]);
  assert.deepEqual(parseTasklist("INFO: No tasks are running which match the specified criteria.\r\n"), []);
  assert.deepEqual(parsePs("systemd\n/usr/bin/obs\n  bash  \n"), ["systemd", "obs", "bash"]);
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
