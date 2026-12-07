"use strict";
/* Knows whether OBS is running by looking at the list of running programs.
   No OBS plugin, password or setting is needed: if obs64.exe is there, OBS is open. */
const { execFile } = require("child_process");
const path = require("path");

const WINDOWS_NAMES = ["obs64.exe", "obs32.exe", "obs.exe"];
const OTHER_NAMES = ["obs"];

function defaultNames(platform = process.platform) {
  return platform === "win32" ? WINDOWS_NAMES.slice() : OTHER_NAMES.slice();
}

/* tasklist prints one CSV row per program: "obs64.exe","1234","Console","1","250,000 K".
   The number is the process id: Windows gives every started program a new one,
   which is how a closed-and-reopened OBS is told apart from one that stayed open. */
function parseTasklist(output) {
  const rows = [];
  String(output).split(/\r?\n/).forEach((line) => {
    const match = /^"([^"]+)"(?:,"(\d+)")?/.exec(line.trim());
    if (match) rows.push({ name: match[1].toLowerCase(), pid: match[2] ? Number(match[2]) : null });
  });
  return rows;
}

/* ps prints "  1234 /usr/bin/obs" */
function parsePs(output) {
  const rows = [];
  String(output).split(/\r?\n/).forEach((line) => {
    const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    if (match) rows.push({ name: path.basename(match[2]).toLowerCase(), pid: Number(match[1]) });
  });
  return rows;
}

function listProcesses(platform = process.platform) {
  return new Promise((resolve, reject) => {
    const options = { windowsHide: true, timeout: 10000, maxBuffer: 8 * 1024 * 1024 };
    const done = (parse) => (error, stdout) => (error ? reject(error) : resolve(parse(stdout)));
    if (platform === "win32") execFile("tasklist", ["/FO", "CSV", "/NH"], options, done(parseTasklist));
    else execFile("ps", ["-A", "-o", "pid=,comm="], options, done(parsePs));
  });
}

function listProcessNames(platform = process.platform) {
  return listProcesses(platform).then((rows) => rows.map((row) => row.name));
}

/* True when none of the OBS processes seen last time is still there, but OBS is. */
function replaced(before, now) {
  const old = before.filter((pid) => pid != null);
  const current = now.filter((pid) => pid != null);
  return old.length > 0 && current.length > 0 && !current.some((pid) => old.includes(pid));
}

/*
  onChange(running, { first, restarted }) fires when OBS opens or closes. "first"
  marks the very first answer after the app starts, so the app can tell "OBS
  just opened" from "OBS was already open when I started". "restarted" marks a
  close and an open reported together, because OBS was closed and opened again
  between two looks.
  onHealth(ok, error) fires when the check itself starts or stops working.
*/
function createObsWatch({
  names = defaultNames(),
  onChange,
  onHealth = () => {},
  list = listProcesses,
  // Look often while waiting for OBS; ease off a little once the stream is running.
  intervals = { closed: 3000, open: 5000, confirm: 1500 },
  missesToClose = 2
}) {
  const wanted = names.map((name) => name.toLowerCase());
  let running = null; // null until the first answer
  let misses = 0;
  let known = []; // process ids of OBS at the last look
  let healthy = null;
  let timer = null;
  let stopped = false;

  async function tick() {
    timer = null;
    try {
      // A plain name is accepted too: it means "running, process id unknown".
      const present = (await list()).map((entry) => (typeof entry === "string" ? { name: entry, pid: null } : entry));
      if (stopped) return;
      const pids = present.filter((entry) => wanted.includes(entry.name)).map((entry) => entry.pid);
      const found = pids.length > 0;
      if (found) {
        misses = 0;
        if (running !== true) {
          const first = running === null;
          running = true;
          onChange(true, { first });
        } else if (replaced(known, pids)) {
          // Same name, different program instance: OBS was closed and opened
          // again faster than we look. That is a new stream, not the old one.
          onChange(false, { first: false, restarted: true });
          onChange(true, { first: false, restarted: true });
        }
        known = pids;
      } else if (running === null) {
        running = false;
        onChange(false, { first: true });
      } else if (running) {
        // One empty answer is not proof: OBS restarting itself looks the same for a second.
        misses += 1;
        if (misses >= missesToClose) {
          running = false;
          misses = 0;
          onChange(false, { first: false });
        }
      }
      if (healthy !== true) { healthy = true; onHealth(true, null); }
    } catch (error) {
      if (stopped) return;
      if (healthy !== false) { healthy = false; onHealth(false, error); }
    }
    if (!stopped) timer = setTimeout(tick, misses ? intervals.confirm : running ? intervals.open : intervals.closed);
  }

  return {
    start() { stopped = false; if (!timer) tick(); },
    stop() { stopped = true; clearTimeout(timer); timer = null; },
    get running() { return running === true; }
  };
}

module.exports = { createObsWatch, listProcesses, listProcessNames, parseTasklist, parsePs, defaultNames };
