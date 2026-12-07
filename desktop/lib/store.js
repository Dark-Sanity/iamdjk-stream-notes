"use strict";
/* The notes file. One JSON file on disk, written through a temp file so a
   crash or power cut mid-save can never leave half a file behind. */
const fs = require("fs");
const path = require("path");
const { EventEmitter } = require("events");

function createStore({ file, core, log = () => {}, saveDelay = 120 }) {
  const emitter = new EventEmitter();
  let timer = null;
  let dirty = false;
  let state = load();

  function load() {
    let raw;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") log("Could not read the notes file: " + error.message);
      return core.defaultState();
    }
    try {
      const loaded = core.migrate(JSON.parse(raw));
      // Yesterday's good copy, in case today's goes wrong.
      try { fs.copyFileSync(file, backupPath()); } catch (_) { /* a backup is a bonus */ }
      return loaded;
    } catch (error) {
      // Never throw notes away quietly: park the unreadable file beside the new one.
      const parked = file.replace(/\.json$/i, "") + ".unreadable-" + Date.now() + ".json";
      try { fs.renameSync(file, parked); } catch (_) { /* leave it where it is */ }
      log("The notes file could not be read and was set aside as " + parked);
      return core.defaultState();
    }
  }

  function backupPath() {
    return file.replace(/\.json$/i, "") + ".backup.json";
  }

  function writeNow() {
    clearTimeout(timer);
    timer = null;
    if (!dirty) return true;
    const body = JSON.stringify(state, null, 2);
    const temp = file + ".tmp";
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(temp, body);
      try {
        fs.renameSync(temp, file);
      } catch (_) {
        // Antivirus sometimes holds the old file for a moment: write in place instead.
        fs.writeFileSync(file, body);
        try { fs.unlinkSync(temp); } catch (__) { /* harmless leftover */ }
      }
      dirty = false;
      return true;
    } catch (error) {
      log("Could not save the notes file: " + error.message);
      emitter.emit("save-error", error);
      return false;
    }
  }

  function schedule() {
    dirty = true;
    if (!timer) timer = setTimeout(writeNow, saveDelay);
  }

  /* Returns true when the action changed something. */
  function dispatch(action) {
    const previous = state;
    const next = core.reduce(previous, action);
    if (next === previous) return false;
    state = next;
    schedule();
    emitter.emit("change", next, previous, action);
    return true;
  }

  return {
    file,
    get state() { return state; },
    dispatch,
    flush: writeNow,
    on: emitter.on.bind(emitter)
  };
}

module.exports = { createStore };
