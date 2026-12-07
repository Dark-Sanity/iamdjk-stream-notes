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

/* tasklist prints one CSV row per program: "obs64.exe","1234","Console","1","250,000 K" */
function parseTasklist(output) {
  const names = [];
  String(output).split(/\r?\n/).forEach((line) => {
    const match = /^"([^"]+)"/.exec(line.trim());
    if (match) names.push(match[1].toLowerCase());
  });
  return names;
}

function parsePs(output) {
  return String(output)
    .split(/\r?\n/)
    .map((line) => path.basename(line.trim()).toLowerCase())
    .filter(Boolean);
}

function listProcessNames(platform = process.platform) {
  return new Promise((resolve, reject) => {
    const options = { windowsHide: true, timeout: 10000, maxBuffer: 8 * 1024 * 1024 };
    const done = (parse) => (error, stdout) => (error ? reject(error) : resolve(parse(stdout)));
    if (platform === "win32") execFile("tasklist", ["/FO", "CSV", "/NH"], options, done(parseTasklist));
    else execFile("ps", ["-A", "-o", "comm="], options, done(parsePs));
  });
}

/*
  onChange(running, { first }) fires when OBS opens or closes. "first" marks the
  very first answer after the app starts, so the app can tell "OBS just opened"
  from "OBS was already open when I started".
  onHealth(ok, error) fires when the check itself starts or stops working.
*/
function createObsWatch({
  names = defaultNames(),
  onChange,
  onHealth = () => {},
  list = listProcessNames,
  // Look often while waiting for OBS; ease off once the stream is running.
  intervals = { closed: 3000, open: 8000, confirm: 1500 },
  missesToClose = 2
}) {
  const wanted = names.map((name) => name.toLowerCase());
  let running = null; // null until the first answer
  let misses = 0;
  let healthy = null;
  let timer = null;
  let stopped = false;

  async function tick() {
    timer = null;
    try {
      const present = await list();
      if (stopped) return;
      const found = wanted.some((name) => present.includes(name));
      if (found) {
        misses = 0;
        if (running !== true) {
          const first = running === null;
          running = true;
          onChange(true, { first });
        }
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

module.exports = { createObsWatch, listProcessNames, parseTasklist, parsePs, defaultNames };
