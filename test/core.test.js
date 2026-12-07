/* Run with: node --test iamdjk-stream-notes/test */
const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../ui/core.js");

const run = (state, ...actions) => actions.reduce((s, a) => Core.reduce(s, a), state);

test("a fresh install has the checklist and nothing else", () => {
  const s = Core.defaultState();
  assert.equal(s.checklist.length, 6);
  assert.deepEqual(s.checklist.slice(0, 3).map((c) => c.label), ["Camera on?", "Water got?", "Microphone muted?"]);
  assert.equal(s.reminders.length, 0);
  assert.equal(Core.isObsOpen(s), false);
  assert.deepEqual(s.presets.map((p) => p.name), ["Default"]);
  assert.equal(s.checklist, Core.activePreset(s).items, "the checklist is the preset's own list");
});

test("adding a reminder trims, flattens and caps the text", () => {
  let s = run(Core.defaultState(), { type: "reminder/add", text: "  fix\n the   shiny\talert  ", at: 1000 });
  assert.equal(s.reminders[0].text, "fix the shiny alert");
  assert.equal(s.reminders[0].source, "me");
  assert.equal(s.reminders[0].from, null);
  s = run(s, { type: "reminder/add", text: "x".repeat(900), at: 2000 });
  assert.equal(s.reminders[0].text.length, Core.MAX_NOTE);
  assert.equal(run(s, { type: "reminder/add", text: "   " }), s, "blank notes are ignored");
});

test("a chat reminder keeps the mod's name and is never treated as markup", () => {
  const s = run(Core.defaultState(), { type: "reminder/add", source: "firebot", from: "<b>kestrel</b>", text: "<img src=x onerror=alert(1)>", at: 1 });
  assert.equal(s.reminders[0].source, "firebot");
  assert.equal(s.reminders[0].from, "<b>kestrel</b>", "stored as plain text; the page writes it with textContent");
  assert.equal(s.reminders[0].text, "<img src=x onerror=alert(1)>");
  const anon = run(Core.defaultState(), { type: "reminder/add", source: "firebot", from: "", text: "hello", at: 1 });
  assert.equal(anon.reminders[0].from, "A mod");
});

test("the same chat reminder twice in a row is saved once", () => {
  const add = (at) => ({ type: "reminder/add", source: "firebot", from: "kestrel_mod", text: "clip that", at });
  let s = run(Core.defaultState(), add(1000), add(5000));
  assert.equal(s.reminders.length, 1);
  s = run(s, add(1000 + 60000));
  assert.equal(s.reminders.length, 2, "a minute later it counts as a new one");
});

test("tick, urgent, edit, delete and undo", () => {
  let s = run(Core.defaultState(),
    { type: "reminder/add", id: "a", text: "one", at: 1 },
    { type: "reminder/add", id: "b", text: "two", at: 2 },
    { type: "reminder/add", id: "c", text: "three", at: 3 });
  s = run(s, { type: "reminder/urgent", id: "a" });
  assert.deepEqual(Core.openReminders(s).map((r) => r.id), ["a", "c", "b"], "urgent first, then newest");
  s = run(s, { type: "reminder/toggle", id: "c", at: 10 });
  assert.deepEqual(Core.openReminders(s).map((r) => r.id), ["a", "b"]);
  assert.deepEqual(Core.doneReminders(s).map((r) => r.id), ["c"]);
  s = run(s, { type: "reminder/edit", id: "b", text: " two, edited " });
  assert.equal(s.reminders.find((r) => r.id === "b").text, "two, edited");
  const removed = s.reminders.find((r) => r.id === "b");
  const index = s.reminders.indexOf(removed);
  const without = run(s, { type: "reminder/remove", id: "b" });
  assert.equal(without.reminders.length, 2);
  const restored = run(without, { type: "reminder/restore", reminder: removed, index });
  assert.deepEqual(restored.reminders.map((r) => r.id), s.reminders.map((r) => r.id));
  assert.equal(run(restored, { type: "reminder/restore", reminder: removed, index }), restored, "restoring twice does nothing");
  assert.equal(run(s, { type: "reminder/clearDone" }).reminders.length, 2);
});

test("an undo cannot smuggle in a malformed reminder", () => {
  const s = run(Core.defaultState(), { type: "reminder/restore", index: 0, reminder: { id: "z", text: "  back\nagain ", source: "firebot", from: "", urgent: 1, extra: "dropped" } });
  assert.deepEqual(Object.keys(s.reminders[0]).sort(), ["createdAt", "doneAt", "from", "id", "sessionId", "source", "text", "urgent"]);
  assert.equal(s.reminders[0].text, "back again");
  assert.equal(s.reminders[0].from, "A mod");
  assert.equal(run(s, { type: "reminder/restore", index: 0, reminder: { id: "y", text: "" } }), s);
  assert.equal(run(s, { type: "reminder/restore", index: 0, reminder: null }), s);
});

test("opening OBS starts a session and clears the ticks; closing ends it", () => {
  let s = run(Core.defaultState(), { type: "check/toggle", id: "c1" }, { type: "check/toggle", id: "c2" });
  assert.deepEqual(Core.progress(s), { total: 6, done: 2, complete: false });
  s = run(s, { type: "obs/opened", at: 1000 });
  assert.equal(Core.isObsOpen(s), true);
  assert.equal(Core.progress(s).done, 0);
  assert.equal(run(s, { type: "obs/opened", at: 2000 }), s, "a second open while open changes nothing");
  s = run(s, { type: "reminder/add", id: "live", text: "during stream", at: 1500 });
  assert.equal(s.reminders[0].sessionId, s.session.id);
  s.checklist.forEach((c) => { s = run(s, { type: "check/toggle", id: c.id }); });
  assert.equal(Core.progress(s).complete, true);
  s = run(s, { type: "obs/closed", at: 9000 });
  assert.equal(Core.isObsOpen(s), false);
  assert.equal(s.session.endedAt, 9000);
  assert.equal(run(s, { type: "obs/closed", at: 9999 }), s);
});

test("an app restart mid-stream resumes instead of wiping the checklist", () => {
  let s = run(Core.defaultState(), { type: "obs/opened", at: 1000 }, { type: "check/toggle", id: "c1" }, { type: "obs/closed", at: 2000 });
  s = run(s, { type: "obs/opened", resume: true, at: 3000 });
  assert.equal(Core.isObsOpen(s), true);
  assert.equal(s.session.startedAt, 1000);
  assert.equal(Core.progress(s).done, 1);
});

test("keeping ticks across streams is a setting", () => {
  let s = run(Core.defaultState(), { type: "settings/set", key: "resetOnObs", value: false }, { type: "check/toggle", id: "c1" }, { type: "obs/opened" });
  assert.equal(Core.progress(s).done, 1);
});

test("checklist editing: add, rename, move, remove, undo in place", () => {
  let s = run(Core.defaultState(), { type: "check/add", id: "new", label: "  Lights on?  " });
  assert.equal(s.checklist.at(-1).label, "Lights on?");
  s = run(s, { type: "check/rename", id: "new", label: "Key light on?" }, { type: "check/move", id: "new", dir: -1 });
  assert.equal(s.checklist.at(-2).label, "Key light on?");
  s = run(s, { type: "check/toggle", id: "c2" }, { type: "check/remove", id: "c2" });
  assert.equal(s.checked.c2, undefined);
  assert.equal(s.checklist.length, 6);
  s = run(s, { type: "check/add", id: "c2", label: "Water got?", index: 1 });
  assert.equal(s.checklist[1].id, "c2");
  assert.equal(run(s, { type: "check/add", id: "c2", label: "dupe" }), s);
  assert.equal(run(s, { type: "check/move", id: "c1", dir: -1 }), s, "the first item cannot move up");
});

// The checklist on screen must always be the list of the preset in use.
const inStep = (s) => s.checklist === Core.activePreset(s).items && s.presets.some((p) => p.id === s.presetId);

test("presets: a checklist per kind of stream, each with its own checks and ticks", () => {
  let s = run(Core.defaultState(), { type: "check/toggle", id: "c1" }, { type: "check/toggle", id: "c2" });
  s = run(s, { type: "preset/add", id: "hunt", name: "  Shiny hunt ", items: s.checklist.map((c) => c.label) });
  assert.deepEqual(s.presets.map((p) => p.name), ["Default", "Shiny hunt"]);
  assert.equal(s.presetId, "hunt", "a new preset becomes the one in use");
  assert.equal(s.checklist.length, 6);
  assert.equal(s.checklist.some((c) => /^c[1-6]$/.test(c.id)), false, "a copy gets its own item ids");
  assert.deepEqual(Core.progress(s), { total: 6, done: 0, complete: false }, "and starts unticked");
  assert.ok(inStep(s));

  // Editing changes the preset in use and leaves the other alone.
  s = run(s, { type: "check/add", id: "counter", label: "Shiny counter reset?" }, { type: "check/remove", id: s.checklist[0].id }, { type: "check/toggle", id: "counter" });
  assert.equal(s.presets[0].items.length, 6);
  assert.equal(s.presets[1].items.length, 6);
  assert.equal(s.presets[1].items.at(-1).label, "Shiny counter reset?");
  assert.ok(inStep(s));

  // Switching brings back that preset's list with its ticks.
  s = run(s, { type: "preset/select", id: "p1" });
  assert.equal(s.checklist[0].label, "Camera on?");
  assert.equal(Core.progress(s).done, 2);
  assert.ok(inStep(s));
  assert.equal(run(s, { type: "preset/select", id: "p1" }), s);
  assert.equal(run(s, { type: "preset/select", id: "nope" }), s);

  // Untick all clears the list in use only; opening OBS clears every list.
  s = run(s, { type: "check/reset" });
  assert.equal(Core.progress(s).done, 0);
  assert.equal(Core.progress(run(s, { type: "preset/select", id: "hunt" })).done, 1);
  s = run(s, { type: "obs/opened" });
  assert.deepEqual(s.checked, {});

  // An item id is never used by two presets, or ticking one would tick both.
  assert.equal(run(s, { type: "check/add", id: "counter", label: "clash" }), s);
});

test("presets: names, limits, rename, delete and undo", () => {
  let s = run(Core.defaultState(), { type: "preset/add", id: "a", name: "Chatting", items: [] });
  assert.deepEqual(s.checklist, [], "an empty preset is allowed");
  assert.equal(run(s, { type: "preset/add", name: "   " }), s, "a preset needs a name");
  assert.equal(run(s, { type: "preset/add", name: "chatting" }), s, "names differ by more than capitals");
  assert.equal(run(s, { type: "preset/add", id: "a", name: "Other" }), s);
  assert.equal(run(s, { type: "preset/add", name: "x".repeat(80), select: false }).presets.at(-1).name.length, Core.MAX_PRESET_NAME);
  assert.equal(run(s, { type: "preset/add", name: "Quiet", select: false }).presetId, "a", "select: false adds without switching");

  s = run(s, { type: "preset/rename", id: "a", name: "Just chatting" });
  assert.equal(s.presets[1].name, "Just chatting");
  assert.equal(run(s, { type: "preset/rename", id: "a", name: "default" }), s, "a rename cannot take another preset's name");
  assert.equal(run(s, { type: "preset/rename", id: "a", name: "" }), s);

  // Deleting the preset in use falls back to a neighbour; undo puts it back, same place, same checks.
  s = run(s, { type: "preset/select", id: "p1" }, { type: "check/toggle", id: "c3" });
  const removed = s.presets[0];
  let after = run(s, { type: "preset/remove", id: "p1" });
  assert.deepEqual(after.presets.map((p) => p.id), ["a"]);
  assert.equal(after.presetId, "a");
  assert.ok(inStep(after));
  assert.equal(run(after, { type: "preset/remove", id: "a" }), after, "the last checklist cannot be deleted");
  after = run(after, { type: "preset/add", id: removed.id, name: removed.name, items: removed.items, index: 0 });
  assert.deepEqual(after.presets.map((p) => p.id), ["p1", "a"]);
  assert.deepEqual(after.checklist.map((c) => c.id), ["c1", "c2", "c3", "c4", "c5", "c6"]);
  assert.equal(Core.progress(after).done, 1, "its ticks come back with it");
  assert.equal(run(s, { type: "preset/remove", id: "a" }).presetId, "p1", "deleting another preset keeps the one in use");

  let full = Core.defaultState();
  for (let i = 0; i < 40; i++) full = run(full, { type: "preset/add", name: "Preset " + i });
  assert.equal(full.presets.length, Core.MAX_PRESETS);
});

test("settings accept only known keys and usable values", () => {
  let s = Core.defaultState();
  assert.equal(run(s, { type: "settings/set", key: "nope", value: 1 }), s);
  assert.equal(run(s, { type: "settings/set", key: "firebotPort", value: 80 }), s, "ports under 1024 are refused");
  assert.equal(run(s, { type: "settings/set", key: "firebotPort", value: 9123 }).settings.firebotPort, 9123);
  assert.equal(run(s, { type: "settings/set", key: "hotkey", value: "alt+shift+r" }).settings.hotkey, "Alt+Shift+R");
  assert.equal(run(s, { type: "settings/set", key: "hotkey", value: "N" }), s, "a bare key is refused");
});

test("shortcut rules match what Windows lets an app register", () => {
  assert.equal(Core.normalizeHotkey("Ctrl+Shift+N"), "Ctrl+Shift+N");
  assert.equal(Core.normalizeHotkey("shift+ctrl+f9"), "Ctrl+Shift+F9");
  assert.equal(Core.normalizeHotkey("Alt+Shift+1"), "Alt+Shift+1");
  assert.equal(Core.normalizeHotkey("Ctrl+N"), "");
  assert.equal(Core.normalizeHotkey("Ctrl+Alt+N"), "");
  assert.equal(Core.normalizeHotkey("Ctrl+Shift+Tab"), "");
});

test("whatever is on disk loads into a valid state", () => {
  assert.deepEqual(Core.migrate(null), Core.defaultState());
  assert.deepEqual(Core.migrate("garbage"), Core.defaultState());
  const s = Core.migrate({
    checklist: [{ id: "x", label: "Only one" }, { id: "x", label: "dupe id" }, { label: "" }, null],
    checked: { x: true, ghost: true },
    reminders: [{ id: "r1", text: "keep me", source: "firebot", from: "mod" }, { text: "" }, 7, { id: "r1", text: "dupe" }],
    session: { id: "s", startedAt: 5, endedAt: null },
    settings: { ping: 0, firebotPort: "abc", hotkey: "bad", extra: true }
  });
  assert.deepEqual(s.checklist, [{ id: "x", label: "Only one" }]);
  assert.deepEqual(s.checked, { x: true });
  assert.deepEqual(s.presets, [{ id: "p1", name: "Default", items: [{ id: "x", label: "Only one" }] }], "a file from before presets keeps its checklist as the first preset");
  assert.equal(s.checklist, s.presets[0].items);
  assert.equal(s.reminders.length, 1);
  assert.equal(s.reminders[0].from, "mod");
  assert.equal(Core.isObsOpen(s), true);
  assert.equal(s.settings.ping, false);
  assert.equal(s.settings.firebotPort, 7472);
  assert.equal(s.settings.hotkey, "Alt+Shift+N");
  assert.equal("extra" in s.settings, false);
});

test("presets on disk load back, and the file cannot break their rules", () => {
  const saved = run(Core.defaultState(),
    { type: "preset/add", id: "hunt", name: "Shiny hunt", items: ["Counter reset?", "Alert tested?"] },
    { type: "check/toggle", id: "c1" });
  const again = Core.migrate(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(again, saved, "a saved file loads back exactly");
  assert.equal(again.checklist, again.presets[1].items);

  const messy = Core.migrate({
    checklist: [{ id: "old", label: "ignored once presets exist" }],
    presets: [
      { id: "a", name: "First", items: [{ id: "i1", label: "One" }, { id: "i1", label: "same id" }, "Two"] },
      { id: "a", name: "Same id" },
      { id: "b", name: "" },
      null,
      { id: "c", name: "Third", items: [{ id: "i1", label: "id used by First" }, { id: "i3", label: "Three" }] }
    ],
    presetId: "gone",
    checked: { i1: true, i3: true, old: true }
  });
  assert.deepEqual(messy.presets.map((p) => p.id), ["a", "c"]);
  assert.deepEqual(messy.presets[0].items.map((c) => c.label), ["One", "Two"]);
  assert.deepEqual(messy.presets[1].items, [{ id: "i3", label: "Three" }]);
  assert.equal(messy.presetId, "a", "an unknown preset falls back to the first");
  assert.equal(messy.checklist, messy.presets[0].items);
  assert.deepEqual(messy.checked, { i1: true, i3: true });
});

test("the Firebot address carries the key and Firebot's own variables", () => {
  const settings = { ...Core.defaultSettings(), firebotKey: "abc 123" };
  assert.equal(Core.firebotUrl(settings, false), "http://127.0.0.1:7472/reminder?key=abc%20123");
  assert.equal(Core.firebotUrl(settings, true), "http://127.0.0.1:7472/reminder?key=abc%20123&from=$user&text=$encodeForUrl[$arg[all]]");
});
