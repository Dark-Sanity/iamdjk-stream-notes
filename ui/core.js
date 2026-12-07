/* IamDJK Stream Notes: shared state logic.
   One file, two homes: the page loads it with a <script> tag, and the desktop
   app's main process loads it with require(). Everything here is plain data
   in, plain data out, so both sides always agree on what an action does. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.DJKCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var VERSION = 1;
  var MAX_NOTE = 300;
  var MAX_LABEL = 80;
  var MAX_NAME = 40;
  var MAX_REMINDERS = 500;
  var MAX_CHECKLIST = 30;
  var DUPLICATE_WINDOW_MS = 15000;

  var DEFAULT_CHECKLIST = [
    "Camera on?",
    "Water got?",
    "Microphone muted?",
    "Stream title and game set?",
    "Alerts and sounds tested?",
    "Phone on silent?"
  ];

  function defaultSettings() {
    return {
      popOnObs: true,        // bring the window up when OBS opens
      resetOnObs: true,      // untick the checklist for each new stream
      recapOnClose: true,    // show what is still open when OBS closes
      ping: false,           // soft sound when a mod's reminder arrives (the stream would hear it)
      autostart: true,       // start with Windows, in the tray
      alwaysOnTop: false,
      hideFromCapture: true, // keep the window out of OBS display capture
      hotkey: "Alt+Shift+N",  // Ctrl+Shift+N would be taken from Chrome, Edge and Discord
      firebotPort: 7472,
      firebotKey: ""
    };
  }

  function defaultState() {
    return {
      v: VERSION,
      checklist: DEFAULT_CHECKLIST.map(function (label, i) {
        return { id: "c" + (i + 1), label: label };
      }),
      checked: {},
      reminders: [],
      session: null, // { id, startedAt, endedAt } for the current or last OBS run
      settings: defaultSettings()
    };
  }

  function uid(prefix) {
    return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  /* One line of plain text: no control characters, no runs of whitespace. */
  function cleanText(value, max) {
    var text = String(value == null ? "" : value)
      .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    var chars = Array.from(text);
    return chars.length > max ? chars.slice(0, max).join("").trim() : text;
  }

  function assign(target, patch) {
    var out = {};
    var key;
    for (key in target) if (Object.prototype.hasOwnProperty.call(target, key)) out[key] = target[key];
    for (key in patch) if (Object.prototype.hasOwnProperty.call(patch, key)) out[key] = patch[key];
    return out;
  }

  function isObsOpen(state) {
    return !!(state.session && !state.session.endedAt);
  }

  function mapReminder(state, id, fn) {
    var changed = false;
    var reminders = state.reminders.map(function (r) {
      if (r.id !== id) return r;
      var next = fn(r);
      if (next !== r) changed = true;
      return next;
    });
    return changed ? assign(state, { reminders: reminders }) : state;
  }

  function trimReminders(list) {
    if (list.length <= MAX_REMINDERS) return list;
    var out = list.slice();
    // Oldest finished reminders go first; open ones only if there is no other way.
    for (var i = out.length - 1; i >= 0 && out.length > MAX_REMINDERS; i--) {
      if (out[i].doneAt) out.splice(i, 1);
    }
    return out.slice(0, MAX_REMINDERS);
  }

  function reduce(state, action) {
    var now = typeof action.at === "number" ? action.at : Date.now();

    switch (action.type) {
      case "reminder/add": {
        var text = cleanText(action.text, MAX_NOTE);
        if (!text) return state;
        var fromChat = action.source === "firebot";
        var from = fromChat ? cleanText(action.from, MAX_NAME) || "A mod" : null;
        // A mod hitting the command twice should not leave two copies.
        var duplicate = state.reminders.some(function (r) {
          return !r.doneAt && r.text === text && r.from === from && now - r.createdAt < DUPLICATE_WINDOW_MS;
        });
        if (duplicate) return state;
        var reminder = {
          id: action.id || uid("r"),
          text: text,
          urgent: !!action.urgent,
          source: fromChat ? "firebot" : "me",
          from: from,
          createdAt: now,
          doneAt: null,
          sessionId: isObsOpen(state) ? state.session.id : null
        };
        return assign(state, { reminders: trimReminders([reminder].concat(state.reminders)) });
      }

      case "reminder/toggle":
        return mapReminder(state, action.id, function (r) {
          return assign(r, { doneAt: r.doneAt ? null : now });
        });

      case "reminder/urgent":
        return mapReminder(state, action.id, function (r) {
          return assign(r, { urgent: !r.urgent });
        });

      case "reminder/edit": {
        var edited = cleanText(action.text, MAX_NOTE);
        if (!edited) return state;
        return mapReminder(state, action.id, function (r) {
          return r.text === edited ? r : assign(r, { text: edited });
        });
      }

      case "reminder/remove": {
        var kept = state.reminders.filter(function (r) { return r.id !== action.id; });
        return kept.length === state.reminders.length ? state : assign(state, { reminders: kept });
      }

      case "reminder/restore": {
        var back = normalizeReminder(action.reminder);
        if (!back || state.reminders.some(function (r) { return r.id === back.id; })) return state;
        var list = state.reminders.slice();
        var index = Math.max(0, Math.min(list.length, action.index | 0));
        list.splice(index, 0, back);
        return assign(state, { reminders: list });
      }

      case "reminder/clearDone": {
        var open = state.reminders.filter(function (r) { return !r.doneAt; });
        return open.length === state.reminders.length ? state : assign(state, { reminders: open });
      }

      case "check/toggle": {
        if (!state.checklist.some(function (c) { return c.id === action.id; })) return state;
        var checked = assign(state.checked, {});
        if (checked[action.id]) delete checked[action.id];
        else checked[action.id] = true;
        return assign(state, { checked: checked });
      }

      case "check/reset":
        return Object.keys(state.checked).length ? assign(state, { checked: {} }) : state;

      case "check/add": {
        var label = cleanText(action.label, MAX_LABEL);
        if (!label || state.checklist.length >= MAX_CHECKLIST) return state;
        var added = { id: action.id || uid("c"), label: label };
        if (state.checklist.some(function (c) { return c.id === added.id; })) return state;
        var withItem = state.checklist.slice();
        // "index" puts an undone removal back where it was; otherwise it goes last.
        var at = typeof action.index === "number" ? Math.max(0, Math.min(withItem.length, action.index)) : withItem.length;
        withItem.splice(at, 0, added);
        return assign(state, { checklist: withItem });
      }

      case "check/rename": {
        var renamed = cleanText(action.label, MAX_LABEL);
        if (!renamed) return state;
        return assign(state, {
          checklist: state.checklist.map(function (c) {
            return c.id === action.id ? assign(c, { label: renamed }) : c;
          })
        });
      }

      case "check/remove": {
        var items = state.checklist.filter(function (c) { return c.id !== action.id; });
        if (items.length === state.checklist.length) return state;
        var stillChecked = assign(state.checked, {});
        delete stillChecked[action.id];
        return assign(state, { checklist: items, checked: stillChecked });
      }

      case "check/move": {
        var from2 = state.checklist.findIndex(function (c) { return c.id === action.id; });
        var to = from2 + (action.dir < 0 ? -1 : 1);
        if (from2 < 0 || to < 0 || to >= state.checklist.length) return state;
        var moved = state.checklist.slice();
        var item = moved.splice(from2, 1)[0];
        moved.splice(to, 0, item);
        return assign(state, { checklist: moved });
      }

      case "obs/opened": {
        // "resume" means the app restarted while OBS was already up: keep the
        // stream's ticks rather than making him redo the checklist mid-stream.
        if (isObsOpen(state)) return state;
        if (action.resume && state.session) {
          return assign(state, { session: assign(state.session, { endedAt: null }) });
        }
        return assign(state, {
          session: { id: action.id || uid("s"), startedAt: now, endedAt: null },
          checked: state.settings.resetOnObs ? {} : state.checked
        });
      }

      case "obs/closed":
        if (!isObsOpen(state)) return state;
        return assign(state, { session: assign(state.session, { endedAt: now }) });

      case "settings/set": {
        if (!Object.prototype.hasOwnProperty.call(defaultSettings(), action.key)) return state;
        // An unusable value keeps the current one rather than snapping back to the default.
        var value = coerceSetting(action.key, action.value, state.settings[action.key]);
        if (state.settings[action.key] === value) return state;
        var patch = {};
        patch[action.key] = value;
        return assign(state, { settings: assign(state.settings, patch) });
      }

      case "state/replace":
        return migrate(action.state);

      default:
        return state;
    }
  }

  function coerceSetting(key, value, fallback) {
    if (typeof fallback === "boolean") return !!value;
    if (key === "firebotPort") {
      var port = Math.round(Number(value));
      return port >= 1024 && port <= 65535 ? port : fallback;
    }
    if (key === "hotkey") return normalizeHotkey(value) || fallback;
    return cleanText(value, 64);
  }

  /* Accepts "ctrl+shift+n" and friends, returns "Ctrl+Shift+N" or "" when the
     combination is one Windows will not let an app register globally. */
  function normalizeHotkey(value) {
    var parts = String(value || "").split("+").map(function (p) { return p.trim(); }).filter(Boolean);
    var mods = { Ctrl: false, Alt: false, Shift: false };
    var key = "";
    parts.forEach(function (part) {
      var p = part.toLowerCase();
      if (p === "ctrl" || p === "control" || p === "cmdorctrl" || p === "commandorcontrol") mods.Ctrl = true;
      else if (p === "alt" || p === "option") mods.Alt = true;
      else if (p === "shift") mods.Shift = true;
      else key = part;
    });
    if (/^[a-z]$/i.test(key)) key = key.toUpperCase();
    else if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(key)) key = key.toUpperCase();
    else if (!/^[0-9]$/.test(key)) return "";
    var count = (mods.Ctrl ? 1 : 0) + (mods.Alt ? 1 : 0) + (mods.Shift ? 1 : 0);
    // Two modifiers, never Ctrl+Alt together (that is AltGr on many keyboards).
    if (count < 2 || (mods.Ctrl && mods.Alt)) return "";
    return (mods.Ctrl ? "Ctrl+" : "") + (mods.Alt ? "Alt+" : "") + (mods.Shift ? "Shift+" : "") + key;
  }

  /* A reminder from outside the reducer (the file, an undo) made safe to keep. */
  function normalizeReminder(r) {
    if (!r || typeof r !== "object") return null;
    var text = cleanText(r.text, MAX_NOTE);
    if (!text) return null;
    var fromChat = r.source === "firebot";
    return {
      id: cleanText(r.id, 40) || uid("r"),
      text: text,
      urgent: !!r.urgent,
      source: fromChat ? "firebot" : "me",
      from: fromChat ? cleanText(r.from, MAX_NAME) || "A mod" : null,
      createdAt: Number(r.createdAt) || Date.now(),
      doneAt: r.doneAt ? Number(r.doneAt) || Date.now() : null,
      sessionId: r.sessionId ? cleanText(r.sessionId, 40) : null
    };
  }

  /* Turns whatever was on disk into a valid state. Never throws. */
  function migrate(raw) {
    var base = defaultState();
    if (!raw || typeof raw !== "object") return base;

    if (Array.isArray(raw.checklist)) {
      var seen = {};
      base.checklist = raw.checklist
        .map(function (c) {
          return c && typeof c === "object" ? { id: String(c.id || uid("c")), label: cleanText(c.label, MAX_LABEL) } : null;
        })
        .filter(function (c) {
          if (!c || !c.label || seen[c.id]) return false;
          seen[c.id] = true;
          return true;
        })
        .slice(0, MAX_CHECKLIST);
    }

    if (raw.checked && typeof raw.checked === "object") {
      base.checklist.forEach(function (c) {
        if (raw.checked[c.id]) base.checked[c.id] = true;
      });
    }

    if (Array.isArray(raw.reminders)) {
      var ids = {};
      base.reminders = raw.reminders
        .map(normalizeReminder)
        .filter(function (r) {
          if (!r || ids[r.id]) return false;
          ids[r.id] = true;
          return true;
        })
        .slice(0, MAX_REMINDERS);
    }

    if (raw.session && typeof raw.session === "object" && Number(raw.session.startedAt)) {
      base.session = {
        id: String(raw.session.id || uid("s")),
        startedAt: Number(raw.session.startedAt),
        endedAt: raw.session.endedAt ? Number(raw.session.endedAt) : null
      };
    }

    if (raw.settings && typeof raw.settings === "object") {
      Object.keys(base.settings).forEach(function (key) {
        if (Object.prototype.hasOwnProperty.call(raw.settings, key)) {
          base.settings[key] = coerceSetting(key, raw.settings[key], base.settings[key]);
        }
      });
    }

    return base;
  }

  /* Open reminders: urgent first, then newest first. */
  function openReminders(state) {
    return state.reminders
      .filter(function (r) { return !r.doneAt; })
      .sort(function (a, b) {
        if (a.urgent !== b.urgent) return a.urgent ? -1 : 1;
        return b.createdAt - a.createdAt;
      });
  }

  function doneReminders(state) {
    return state.reminders
      .filter(function (r) { return r.doneAt; })
      .sort(function (a, b) { return b.doneAt - a.doneAt; });
  }

  function progress(state) {
    var total = state.checklist.length;
    var done = state.checklist.filter(function (c) { return state.checked[c.id]; }).length;
    return { total: total, done: done, complete: total > 0 && done === total };
  }

  /* The address Firebot calls. Kept here so the page and the listener can
     never drift apart on its shape. */
  function firebotUrl(settings, withVariables) {
    var url = "http://127.0.0.1:" + settings.firebotPort + "/reminder?key=" + encodeURIComponent(settings.firebotKey || "");
    return withVariables ? url + "&from=$user&text=$encodeForUrl[$arg[all]]" : url;
  }

  return {
    VERSION: VERSION,
    MAX_NOTE: MAX_NOTE,
    MAX_LABEL: MAX_LABEL,
    defaultState: defaultState,
    defaultSettings: defaultSettings,
    reduce: reduce,
    migrate: migrate,
    cleanText: cleanText,
    normalizeHotkey: normalizeHotkey,
    isObsOpen: isObsOpen,
    openReminders: openReminders,
    doneReminders: doneReminders,
    progress: progress,
    firebotUrl: firebotUrl,
    uid: uid
  };
});
