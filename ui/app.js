/* IamDJK Stream Notes: the main window.
   The page talks to a "host". In the Windows app the host is the main process
   (real OBS watch, real Firebot listener, a file on disk). In the browser
   preview it is a stand-in at the bottom of this file that fakes all three. */
(function () {
  "use strict";

  var Core = window.DJKCore;
  var h = window.DJKDom.h;
  var icon = window.DJKDom.icon;
  var $ = function (id) { return document.getElementById(id); };

  var host = window.djkHost || createPreviewHost();
  var isDesktop = host.kind === "desktop";

  var state = Core.defaultState();
  var status = { firebot: { state: "starting" }, hotkey: { ok: true }, version: "" };
  var ui = {
    view: "reminders",
    filter: "all",
    editing: null,        // { id, draft } while a reminder's text is being edited
    editList: false,      // checklist edit mode
    labelDrafts: {},
    newItem: "",
    newPreset: null,      // { name, from: "copy" | "empty", error } while the new-preset form is open
    presetName: null,     // the preset's name while it is being retyped
    doneOpen: false,
    recap: null,          // { startedAt, endedAt } while the after-stream sheet is up
    recapFocus: false,
    jotUrgent: false,
    recording: false,     // waiting for a new shortcut
    hotkeyError: "",
    freshId: null,
    lastIn: null          // { from, at } of the latest chat reminder
  };

  /* ---------- formatting ---------- */
  var timeFmt = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
  var dayFmt = new Intl.DateTimeFormat([], { weekday: "short", day: "numeric", month: "short" });

  function clock(ts) { return timeFmt.format(new Date(ts)); }

  function when(ts) {
    var now = new Date();
    var midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var day = ts >= midnight ? "Today" : ts >= midnight - 864e5 ? "Yesterday" : dayFmt.format(new Date(ts));
    return day + " " + clock(ts);
  }

  function duration(ms) {
    var minutes = Math.round(ms / 60000);
    if (minutes < 1) return "under a minute";
    var hours = Math.floor(minutes / 60);
    var rest = minutes % 60;
    return hours ? hours + " h" + (rest ? " " + rest + " m" : "") : rest + " m";
  }

  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }

  /* ---------- render ---------- */
  /* A click must end on the button it started on. Typing in a field and then
     clicking a button makes the field save itself first, and redrawing the
     view at that moment, between press and release, would lose the click.
     So while the mouse button or a finger is down, redraws wait. */
  var pointerDown = false;
  var renderOwed = false;
  var pointerTimer = null;

  function pointerPressed() {
    pointerDown = true;
    clearTimeout(pointerTimer);
    pointerTimer = setTimeout(pointerReleased, 1500); // a press that never ends must not freeze the window
  }

  function pointerReleased() {
    clearTimeout(pointerTimer);
    if (!pointerDown) return;
    pointerDown = false;
    // After the click itself has been handled, catch up on anything that waited.
    if (renderOwed) setTimeout(function () { if (renderOwed) render(); }, 0);
  }

  function render() {
    if (pointerDown) { renderOwed = true; return; }
    renderOwed = false;
    keepFocus(function () {
      renderChrome();
      if (ui.view === "reminders") renderReminders();
      else if (ui.view === "checklist") renderChecklist();
      else renderSettings();
      renderRecap();
      syncBench();
    });
    if (ui.recapFocus) {
      ui.recapFocus = false;
      var gotIt = $("recap-close");
      if (gotIt) gotIt.focus();
    }
  }

  /* Views are rebuilt from state, so put the caret back where it was. */
  function keepFocus(fn) {
    var active = document.activeElement;
    var key = active && active.getAttribute ? active.getAttribute("data-fk") : null;
    var start = null;
    var end = null;
    if (key && typeof active.selectionStart === "number") {
      try { start = active.selectionStart; end = active.selectionEnd; } catch (e) { /* number inputs */ }
    }
    fn();
    if (!key) return;
    var again = document.querySelector('[data-fk="' + key.replace(/["\\]/g, "\\$&") + '"]');
    if (!again || again === document.activeElement) return;
    again.focus({ preventScroll: true });
    if (start !== null) {
      try { again.setSelectionRange(start, end); } catch (e) { /* not a text field */ }
    }
  }

  function statusModel() {
    var p = Core.progress(state);
    var open = Core.openReminders(state).length;
    var s = state.session;
    if (Core.isObsOpen(state)) {
      var opened = "OBS opened " + clock(s.startedAt) + ".";
      var which = state.presets.length > 1 ? Core.activePreset(state).name + " checklist" : "Pre-stream check";
      if (!p.total) return { mode: "open", eyebrow: "OBS is open", title: "No checklist yet", sub: "Add your checks under Pre-stream." };
      if (p.complete) return { mode: "charged", eyebrow: which, title: "Ready to go live", sub: "All " + p.total + " checked. " + opened };
      return { mode: "open", eyebrow: which, title: p.done + " of " + p.total + " ready", sub: opened };
    }
    if (s && s.endedAt && Date.now() - s.endedAt < 12 * 3600e3) {
      return {
        mode: "closed",
        eyebrow: "Stream wrapped",
        title: open ? plural(open, "reminder", "reminders") + " open" : "Nothing left over",
        sub: "OBS closed " + clock(s.endedAt) + "."
      };
    }
    return {
      mode: "closed",
      eyebrow: "Standing by",
      title: "OBS is closed",
      sub: state.settings.popOnObs ? "Your checklist pops up when OBS opens." : "Open OBS to start the pre-stream check."
    };
  }

  var CIRC = 2 * Math.PI * 35;

  function renderChrome() {
    var obsOpen = Core.isObsOpen(state);
    var p = Core.progress(state);
    var model = statusModel();

    $("obs-pill").dataset.state = obsOpen ? "open" : "closed";
    $("obs-pill-text").textContent = obsOpen ? "OBS open" : "OBS closed";

    var strip = $("status");
    if (strip.dataset.mode !== model.mode) strip.dataset.mode = model.mode;
    $("status-eyebrow").textContent = model.eyebrow;
    $("status-title").textContent = model.title;
    $("status-sub").textContent = model.sub;

    var fraction = p.total ? p.done / p.total : 0;
    var meter = $("meter");
    meter.style.strokeDasharray = CIRC.toFixed(2);
    meter.style.strokeDashoffset = (CIRC * (1 - fraction)).toFixed(2);
    meter.style.opacity = fraction ? "1" : "0";

    $("count-reminders").textContent = String(Core.openReminders(state).length);
    $("count-checklist").textContent = p.done + "/" + p.total;

    ["reminders", "checklist", "settings"].forEach(function (name) {
      var selected = ui.view === name;
      var tab = $("tab-" + name);
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      $("view-" + name).hidden = !selected;
    });

    var flag = $("jot-urgent");
    flag.setAttribute("aria-pressed", String(ui.jotUrgent));
    flag.setAttribute("aria-label", ui.jotUrgent ? "Urgent, press to undo" : "Mark urgent");

    var fb = status.firebot || {};
    var dot = $("fb-dot");
    var text;
    dot.className = "dot";
    if (fb.state === "listening" || fb.state === "simulated") {
      dot.classList.add("ok");
      text = fb.state === "simulated" ? "Firebot link simulated" : "Firebot link ready";
      if (ui.lastIn) text += ", last from " + ui.lastIn.from + " at " + clock(ui.lastIn.at);
    } else if (fb.state === "error") {
      dot.classList.add("bad");
      text = "Firebot link down. Open Settings to fix it.";
    } else {
      text = "Firebot link starting";
    }
    $("fb-text").textContent = text;
    $("hotkey-hint").textContent = state.settings.hotkey + " quick note";
  }

  /* ---------- reminders ---------- */
  function renderReminders() {
    var root = $("view-reminders");
    root.textContent = "";
    var open = Core.openReminders(state);
    var done = Core.doneReminders(state);

    if (!open.length && !done.length) {
      root.appendChild(h("div", { class: "empty" },
        h("strong", { text: "Nothing to remember yet" }),
        h("p", { text: "Type a note above and press Enter. Mods can send one from chat with !reminder." })
      ));
      return;
    }

    var fromMods = open.filter(function (r) { return r.source === "firebot"; });
    var urgent = open.filter(function (r) { return r.urgent; });
    if ((ui.filter === "mods" && !fromMods.length) || (ui.filter === "urgent" && !urgent.length)) ui.filter = "all";

    if (open.length > 1 && (fromMods.length || urgent.length)) {
      root.appendChild(h("div", { class: "chips", role: "group", "aria-label": "Show" },
        filterChip("all", "All " + open.length),
        fromMods.length ? filterChip("mods", "From mods " + fromMods.length) : null,
        urgent.length ? filterChip("urgent", "Urgent " + urgent.length) : null
      ));
    }

    var shown = ui.filter === "mods" ? fromMods : ui.filter === "urgent" ? urgent : open;
    if (!open.length) {
      root.appendChild(h("div", { class: "empty" },
        h("strong", { text: "All caught up" }),
        h("p", { text: "Every reminder is ticked off." })
      ));
    }
    shown.forEach(function (r) { root.appendChild(reminderRow(r)); });

    if (done.length) {
      root.appendChild(h("div", { class: "disclosure" },
        h("button", {
          class: "toggle",
          type: "button",
          "aria-expanded": String(ui.doneOpen),
          "data-fk": "done-toggle",
          onclick: function () { ui.doneOpen = !ui.doneOpen; render(); }
        }, icon("down"), "Done " + done.length),
        h("span", { class: "spacer" }),
        ui.doneOpen ? h("button", {
          class: "btn small ghost",
          type: "button",
          text: "Clear done",
          onclick: function () {
            var removed = done.slice();
            var positions = removed.map(function (r) { return state.reminders.indexOf(r); });
            host.dispatch({ type: "reminder/clearDone" });
            toast(plural(removed.length, "finished reminder", "finished reminders") + " cleared", {
              label: "Undo",
              run: function () {
                // Put them back oldest position first so each index is still right.
                removed
                  .map(function (r, i) { return { r: r, at: positions[i] }; })
                  .sort(function (a, b) { return a.at - b.at; })
                  .forEach(function (x) { host.dispatch({ type: "reminder/restore", reminder: x.r, index: x.at }); });
              }
            });
          }
        }) : null
      ));
      if (ui.doneOpen) done.forEach(function (r) { root.appendChild(reminderRow(r)); });
    }
  }

  function filterChip(name, label) {
    return h("button", {
      class: "chipbtn",
      type: "button",
      "aria-pressed": String(ui.filter === name),
      "data-fk": "filter:" + name,
      text: label,
      onclick: function () { ui.filter = name; render(); }
    });
  }

  function reminderRow(r) {
    var isDone = !!r.doneAt;
    var editing = !isDone && ui.editing && ui.editing.id === r.id;
    var body;

    if (editing) {
      body = h("form", {
        class: "edit",
        onsubmit: function (event) {
          event.preventDefault();
          var draft = ui.editing.draft;
          ui.editing = null;
          host.dispatch({ type: "reminder/edit", id: r.id, text: draft });
          render();
        }
      },
        h("input", {
          class: "field",
          type: "text",
          maxlength: Core.MAX_NOTE,
          value: ui.editing.draft,
          "aria-label": "Edit reminder",
          "data-fk": "edit:" + r.id,
          oninput: function (event) { ui.editing.draft = event.target.value; },
          onkeydown: function (event) {
            if (event.key === "Escape") {
              event.stopPropagation();
              ui.editing = null;
              render();
            }
          }
        }),
        h("button", { class: "btn small primary", type: "submit", text: "Save" }),
        h("button", {
          class: "btn small ghost",
          type: "button",
          text: "Cancel",
          onclick: function () { ui.editing = null; render(); }
        })
      );
    } else {
      body = h("div", null,
        h("p", { class: "row-text", text: r.text }),
        h("div", { class: "row-meta" },
          r.urgent && !isDone ? h("span", { class: "chip hot", text: "Urgent" }) : null,
          r.source === "firebot" ? h("span", { class: "chip", text: "Mod: " + r.from }) : h("span", { text: "You" }),
          h("span", { text: isDone ? "done " + when(r.doneAt) : when(r.createdAt) })
        )
      );
    }

    return h("div", { class: "row" + (r.urgent && !isDone ? " urgent" : "") + (isDone ? " done" : "") + (r.id === ui.freshId ? " fresh" : "") },
      h("button", {
        class: "tick",
        type: "button",
        role: "checkbox",
        "aria-checked": String(isDone),
        "aria-label": (isDone ? "Reopen: " : "Mark done: ") + r.text,
        "data-fk": "tick:" + r.id,
        onclick: function () { host.dispatch({ type: "reminder/toggle", id: r.id }); }
      }, icon("check")),
      body,
      h("div", { class: "row-actions" },
        isDone ? null : h("button", {
          class: "iconbtn flag",
          type: "button",
          "aria-pressed": String(r.urgent),
          "aria-label": r.urgent ? "Remove urgent" : "Mark urgent",
          title: r.urgent ? "Remove urgent" : "Mark urgent",
          "data-fk": "urgent:" + r.id,
          onclick: function () { host.dispatch({ type: "reminder/urgent", id: r.id }); }
        }, icon("bolt")),
        isDone || editing ? null : h("button", {
          class: "iconbtn",
          type: "button",
          "aria-label": "Edit",
          title: "Edit",
          onclick: function () {
            ui.editing = { id: r.id, draft: r.text };
            render();
            var field = document.querySelector('[data-fk="edit:' + r.id + '"]');
            if (field) { field.focus(); field.setSelectionRange(field.value.length, field.value.length); }
          }
        }, icon("pencil")),
        h("button", {
          class: "iconbtn danger",
          type: "button",
          "aria-label": "Delete",
          title: "Delete",
          onclick: function () {
            var index = state.reminders.indexOf(r);
            host.dispatch({ type: "reminder/remove", id: r.id });
            toast("Reminder deleted", {
              label: "Undo",
              run: function () { host.dispatch({ type: "reminder/restore", reminder: r, index: index }); }
            });
          }
        }, icon("trash"))
      )
    );
  }

  function addReminder(text, urgent) {
    var id = Core.uid("r");
    ui.freshId = id;
    host.dispatch({ type: "reminder/add", id: id, text: text, urgent: urgent });
    setTimeout(function () { if (ui.freshId === id) ui.freshId = null; }, 1200);
  }

  /* ---------- checklist ---------- */
  function renderChecklist() {
    var root = $("view-checklist");
    root.textContent = "";
    var p = Core.progress(state);

    var active = Core.activePreset(state);

    if (ui.editList) {
      root.appendChild(h("div", { class: "presetname" },
        h("label", { class: "hint", for: "preset-rename", text: "Preset name" }),
        h("input", {
          class: "field",
          id: "preset-rename",
          type: "text",
          maxlength: Core.MAX_PRESET_NAME,
          value: ui.presetName !== null ? ui.presetName : active.name,
          "data-fk": "preset-rename",
          oninput: function (event) { ui.presetName = event.target.value; },
          onchange: function (event) {
            var wanted = Core.cleanText(event.target.value, Core.MAX_PRESET_NAME);
            ui.presetName = null;
            if (wanted && wanted !== active.name) {
              if (presetNameTaken(wanted, active.id)) toast("You already have a preset called " + wanted + ".");
              else host.dispatch({ type: "preset/rename", id: active.id, name: wanted });
            }
            render();
          },
          onkeydown: function (event) { if (event.key === "Enter") event.target.blur(); }
        })
      ));

      state.checklist.forEach(function (c, index) {
        root.appendChild(h("div", { class: "editrow" },
          h("button", {
            class: "iconbtn", type: "button", "aria-label": "Move up", title: "Move up",
            disabled: index === 0, "data-fk": "up:" + c.id,
            onclick: function () { host.dispatch({ type: "check/move", id: c.id, dir: -1 }); }
          }, icon("up")),
          h("button", {
            class: "iconbtn", type: "button", "aria-label": "Move down", title: "Move down",
            disabled: index === state.checklist.length - 1, "data-fk": "down:" + c.id,
            onclick: function () { host.dispatch({ type: "check/move", id: c.id, dir: 1 }); }
          }, icon("down")),
          h("input", {
            class: "field",
            type: "text",
            maxlength: Core.MAX_LABEL,
            value: Object.prototype.hasOwnProperty.call(ui.labelDrafts, c.id) ? ui.labelDrafts[c.id] : c.label,
            "aria-label": "Checklist item " + (index + 1),
            "data-fk": "label:" + c.id,
            oninput: function (event) { ui.labelDrafts[c.id] = event.target.value; },
            onchange: function (event) {
              delete ui.labelDrafts[c.id];
              if (event.target.value.trim()) host.dispatch({ type: "check/rename", id: c.id, label: event.target.value });
              render();
            },
            onkeydown: function (event) { if (event.key === "Enter") event.target.blur(); }
          }),
          h("button", {
            class: "iconbtn danger", type: "button", "aria-label": "Remove " + c.label, title: "Remove",
            onclick: function () {
              host.dispatch({ type: "check/remove", id: c.id });
              toast("Removed from the checklist", {
                label: "Undo",
                run: function () { host.dispatch({ type: "check/add", id: c.id, label: c.label, index: index }); }
              });
            }
          }, icon("trash"))
        ));
      });

      root.appendChild(h("form", {
        class: "addrow",
        onsubmit: function (event) {
          event.preventDefault();
          if (!ui.newItem.trim()) return;
          host.dispatch({ type: "check/add", label: ui.newItem });
          ui.newItem = "";
          render();
        }
      },
        h("input", {
          class: "field",
          type: "text",
          maxlength: Core.MAX_LABEL,
          placeholder: "Add a check, like Lights on?",
          value: ui.newItem,
          "aria-label": "New checklist item",
          "data-fk": "newitem",
          oninput: function (event) { ui.newItem = event.target.value; }
        }),
        h("button", { class: "btn", type: "submit" }, icon("plus"), "Add")
      ));

      root.appendChild(h("div", { class: "viewfoot" },
        h("p", { class: "hint", text: "Changes save as you go." }),
        state.presets.length > 1 ? h("button", {
          class: "btn small ghost", type: "button", text: "Delete preset",
          onclick: function () {
            var index = state.presets.indexOf(active);
            ui.editList = false;
            ui.labelDrafts = {};
            ui.presetName = null;
            host.dispatch({ type: "preset/remove", id: active.id });
            toast("Preset " + active.name + " deleted", {
              label: "Undo",
              run: function () {
                host.dispatch({ type: "preset/add", id: active.id, name: active.name, items: active.items, index: index });
              }
            });
            render();
          }
        }) : null,
        h("button", {
          class: "btn primary", type: "button", text: "Done editing", "data-fk": "edit-list",
          onclick: function () { ui.editList = false; ui.labelDrafts = {}; ui.presetName = null; render(); }
        })
      ));
      return;
    }

    root.appendChild(presetBar(active));
    if (ui.newPreset) root.appendChild(newPresetForm(active));

    if (!state.checklist.length) {
      root.appendChild(h("div", { class: "empty" },
        h("strong", { text: "No checklist yet" }),
        h("p", { text: "Add the things to check before going live." })
      ));
    }

    if (p.complete && Core.isObsOpen(state)) {
      root.appendChild(h("div", { class: "banner" },
        h("p", { text: "Ready to go live. Have a good one." }),
        h("button", {
          class: "btn small", type: "button", text: "Go to reminders",
          onclick: function () { ui.view = "reminders"; render(); }
        })
      ));
    }

    state.checklist.forEach(function (c) {
      root.appendChild(h("button", {
        class: "check",
        type: "button",
        role: "checkbox",
        "aria-checked": String(!!state.checked[c.id]),
        "data-fk": "check:" + c.id,
        onclick: function () { host.dispatch({ type: "check/toggle", id: c.id }); }
      },
        h("span", { class: "box" }, icon("check")),
        h("span", { class: "label", text: c.label })
      ));
    });

    root.appendChild(h("div", { class: "viewfoot" },
      h("p", { class: "hint", text: state.settings.resetOnObs ? "Ticks clear each time OBS opens." : "Ticks stay until you clear them." }),
      p.done ? h("button", {
        class: "btn small ghost", type: "button", text: "Untick all",
        onclick: function () { host.dispatch({ type: "check/reset" }); }
      }) : null,
      h("button", {
        class: "btn small", type: "button", "data-fk": "edit-list",
        onclick: function () { ui.editList = true; render(); }
      }, icon("pencil"), "Edit list")
    ));
  }

  /* Presets: one checklist per kind of stream. A click switches to it. */
  function presetNameTaken(name, exceptId) {
    var wanted = name.toLowerCase();
    return state.presets.some(function (p) { return p.id !== exceptId && p.name.toLowerCase() === wanted; });
  }

  function presetBar(active) {
    return h("div", { class: "chips presets", role: "group", "aria-label": "Checklist preset" },
      state.presets.map(function (p) {
        return h("button", {
          class: "chipbtn",
          type: "button",
          "aria-pressed": String(p.id === active.id),
          "data-fk": "preset:" + p.id,
          text: p.name,
          onclick: function () {
            if (p.id === active.id) return;
            ui.newPreset = null;
            host.dispatch({ type: "preset/select", id: p.id });
            render();
          }
        });
      }),
      !ui.newPreset && state.presets.length < Core.MAX_PRESETS ? h("button", {
        class: "chipbtn add",
        type: "button",
        "data-fk": "preset-new",
        onclick: function () {
          ui.newPreset = { name: "", from: "copy", error: "" };
          render();
          $("preset-name").focus();
        }
      }, icon("plus"), "New preset") : null
    );
  }

  function newPresetForm(active) {
    var draft = ui.newPreset;
    function cancel() { ui.newPreset = null; render(); }
    function choice(value, label) {
      return h("button", {
        class: "chipbtn",
        type: "button",
        "aria-pressed": String(draft.from === value),
        "data-fk": "preset-from:" + value,
        text: label,
        onclick: function () { draft.from = value; render(); }
      });
    }
    return h("form", {
      class: "card presetform",
      autocomplete: "off",
      onsubmit: function (event) {
        event.preventDefault();
        var name = Core.cleanText(draft.name, Core.MAX_PRESET_NAME);
        if (!name || presetNameTaken(name, null)) {
          draft.error = name ? "You already have a preset called " + name + "." : "Give the preset a name.";
          render();
          $("preset-name").focus();
          return;
        }
        // Straight into Edit list, so the new checklist can be shaped right away.
        ui.newPreset = null;
        ui.editList = true;
        host.dispatch({
          type: "preset/add",
          name: name,
          items: draft.from === "copy" ? state.checklist.map(function (c) { return c.label; }) : []
        });
        render();
      }
    },
      h("label", { class: "setting-name", for: "preset-name", text: "New preset" }),
      h("input", {
        class: "field",
        id: "preset-name",
        type: "text",
        maxlength: Core.MAX_PRESET_NAME,
        placeholder: "Name it, like Shiny hunt",
        value: draft.name,
        "data-fk": "preset-name",
        oninput: function (event) {
          draft.name = event.target.value;
          if (draft.error) { draft.error = ""; render(); } // the complaint was about the old name
        },
        onkeydown: function (event) {
          if (event.key === "Escape") { event.stopPropagation(); cancel(); }
        }
      }),
      h("div", { class: "rowflex", role: "group", "aria-label": "Start from" },
        h("span", { class: "hint", text: "Start from" }),
        choice("copy", "A copy of " + active.name),
        choice("empty", "An empty list")
      ),
      draft.error ? h("p", { class: "setting-help bad", role: "alert", text: draft.error }) : null,
      h("div", { class: "rowflex" },
        h("button", { class: "btn primary small", type: "submit", text: "Create preset" }),
        h("button", { class: "btn small ghost", type: "button", text: "Cancel", onclick: cancel })
      )
    );
  }

  /* ---------- settings ---------- */
  function switchRow(key, name, help, desktopOnly) {
    var on = !!state.settings[key];
    return h("div", { class: "setting" },
      h("div", { class: "setting-text" },
        h("p", { class: "setting-name" }, name, desktopOnly && !isDesktop ? h("span", { class: "tag", text: "Windows app" }) : null),
        h("p", { class: "setting-help", text: help })
      ),
      h("button", {
        class: "switch",
        type: "button",
        role: "switch",
        "aria-checked": String(on),
        "aria-label": name,
        "data-fk": "switch:" + key,
        onclick: function () { host.dispatch({ type: "settings/set", key: key, value: !on }); }
      })
    );
  }

  function renderSettings() {
    var root = $("view-settings");
    root.textContent = "";
    var hotkeyProblem = ui.hotkeyError ||
      (status.hotkey && status.hotkey.ok === false ? "Another app already uses this shortcut. Pick a different one." : "");

    root.appendChild(h("h2", { class: "group-title", text: "With OBS" }));
    if (status.obs && status.obs.ok === false) {
      root.appendChild(h("div", { class: "card" },
        h("p", { class: "statusline bad" }, h("span", { class: "dot bad" }), "Cannot check whether OBS is running"),
        h("p", { class: "hint", text: (status.obs.error || "Windows did not answer") + ". The checklist will not pop up by itself until this is fixed." })
      ));
    }
    root.appendChild(switchRow("popOnObs", "Pop up when OBS opens", "Brings this window forward with the pre-stream checklist."));
    root.appendChild(switchRow("resetOnObs", "Fresh checklist each stream", "Clears the ticks every time OBS opens."));
    root.appendChild(switchRow("recapOnClose", "Recap when OBS closes", "Shows what is still open once the stream is over."));

    root.appendChild(h("h2", { class: "group-title", text: "Quick note" }));
    root.appendChild(h("div", { class: "setting" },
      h("div", { class: "setting-text" },
        h("p", { class: "setting-name" }, "Shortcut", isDesktop ? null : h("span", { class: "tag", text: "Windows app" })),
        h("p", {
          class: "setting-help" + (hotkeyProblem ? " bad" : ""),
          text: hotkeyProblem || "Opens a small note box over whatever is on screen."
        })
      ),
      h("kbd", { text: ui.recording ? "Press keys" : state.settings.hotkey }),
      h("button", {
        class: "btn small",
        type: "button",
        "data-fk": "hotkey-change",
        text: ui.recording ? "Cancel" : "Change",
        onclick: function () { ui.recording = !ui.recording; ui.hotkeyError = ""; render(); }
      })
    ));
    root.appendChild(switchRow("ping", "Sound for mod reminders", "A soft ping when a mod sends one. It plays through desktop audio, so the stream hears it too."));

    root.appendChild(h("h2", { class: "group-title", text: "Window" }));
    root.appendChild(switchRow("autostart", "Start with Windows", "Waits in the system tray until OBS opens.", true));
    root.appendChild(switchRow("hideFromCapture", "Hide from stream capture", "Viewers never see this window, even if OBS captures the whole screen.", true));
    root.appendChild(switchRow("alwaysOnTop", "Keep on top", "Stays above other windows.", true));

    root.appendChild(h("h2", { class: "group-title", text: "Firebot" }));
    root.appendChild(firebotCard());

    root.appendChild(h("h2", { class: "group-title", text: "Notes" }));
    root.appendChild(h("div", { class: "setting" },
      h("div", { class: "setting-text" },
        h("p", { class: "setting-name", text: "Copy open reminders" }),
        h("p", { class: "setting-help", text: "As a plain list, ready to paste anywhere." })
      ),
      h("button", {
        class: "btn small", type: "button",
        onclick: function () { copy(remindersAsText(), "Open reminders copied"); }
      }, icon("copy"), "Copy")
    ));
    if (isDesktop) {
      root.appendChild(h("div", { class: "setting" },
        h("div", { class: "setting-text" },
          h("p", { class: "setting-name", text: "Notes file" }),
          h("p", { class: "setting-help", text: "Everything is saved to one file on this PC." })
        ),
        h("button", {
          class: "btn small", type: "button", text: "Show in folder",
          onclick: function () { host.windowAction("dataFolder"); }
        })
      ));
    }

    root.appendChild(h("h2", { class: "group-title", text: "Updates" }));
    root.appendChild(updateCard());

    if (!isDesktop) {
      root.appendChild(h("p", { class: "hint", text: "Preview build. OBS and Firebot are simulated here, and notes stay in this browser." }));
    }
  }

  /* The app only looks for a newer version when he asks. The Windows app does
     the asking and the installing; this card shows where it has got to. */
  function updateCard() {
    var up = status.update || { state: "idle" };
    var version = status.version || "";
    var latest = up.latest || "";
    var busy = up.state === "checking";
    var line;
    var hints = [];
    var meter = null;
    var buttons = [];

    function act(name, label, primary) {
      return h("button", {
        class: primary ? "btn primary" : "btn small",
        type: "button",
        text: label,
        "data-fk": "update:" + name,
        "aria-disabled": busy && name === "check" ? "true" : null,
        onclick: function () { host.update(name); }
      });
    }

    if (up.state === "checking") {
      line = h("p", { class: "statusline" }, h("span", { class: "dot" }), "Checking for a newer version");
      buttons.push(act("check", "Checking"));
    } else if (up.state === "current") {
      line = h("p", { class: "statusline" }, h("span", { class: "dot ok" }), "Version " + version + " is the newest");
      buttons.push(act("check", "Check again"));
    } else if (up.state === "available") {
      line = h("p", { class: "statusline" }, h("span", { class: "dot ok" }), "Version " + latest + " is out");
      if (up.canInstall) {
        hints.push("You have " + version + ". Updating takes about a minute: the app closes, installs the new version and opens again. Your notes, checklists and settings are kept.");
        if (Core.isObsOpen(state)) hints.push("OBS is open. The app is away while it updates, so you may want to wait until after the stream.");
        buttons.push(act("install", "Download and install", true));
      } else {
        hints.push("You have " + version + ". This copy was not set up by the installer, so it cannot update itself. Get the new installer from the download page.");
        buttons.push(act("page", "Open the download page", true));
      }
    } else if (up.state === "downloading") {
      line = h("p", { class: "statusline" }, h("span", { class: "dot" }), "Downloading version " + latest,
        h("span", { class: "num", text: (up.progress || 0) + "%" }));
      meter = h("progress", { class: "meter", max: "100", value: up.progress || 0, "aria-label": "Download progress" });
      buttons.push(act("cancel", "Cancel"));
    } else if (up.state === "installing") {
      line = h("p", { class: "statusline" }, h("span", { class: "dot ok" }), "Installing version " + latest);
      hints.push("The app closes now and opens again when the update is in.");
    } else if (up.state === "error") {
      line = h("p", { class: "statusline bad" }, h("span", { class: "dot bad" }), up.error || "Could not check for updates.");
      buttons.push(act("check", "Try again"), act("page", "Open the download page"));
    } else {
      line = h("p", { class: "statusline" }, h("span", { class: "dot" }), "Version " + version);
      hints.push("Looks on GitHub for a newer version. The app only checks when you press the button.");
      buttons.push(act("check", "Check for updates"));
    }
    line.setAttribute("role", "status");

    return h("div", { class: "card", id: "update-card" },
      line,
      meter,
      hints.map(function (text) { return h("p", { class: "hint", text: text }); }),
      buttons.length ? h("div", { class: "rowflex" }, buttons) : null,
      isDesktop ? null : h("p", { class: "g-note", text: "Simulated in this preview. The version numbers are examples and nothing is downloaded." })
    );
  }

  function firebotCard() {
    var fb = status.firebot || {};
    // Every install has its own key. The preview shows a made-up one, so its
    // address is marked as an example and cannot be copied into Firebot by mistake.
    var url = Core.firebotUrl(isDesktop ? state.settings : Object.assign({}, state.settings, { firebotKey: "EXAMPLE-ONLY" }), true);
    var line;
    if (fb.state === "listening") {
      line = h("p", { class: "statusline" }, h("span", { class: "dot ok" }), "Listening on this PC, port " + fb.port);
    } else if (fb.state === "simulated") {
      line = h("p", { class: "statusline" }, h("span", { class: "dot ok" }), "Simulated in this preview");
    } else if (fb.state === "error") {
      line = h("p", { class: "statusline bad" }, h("span", { class: "dot bad" }),
        "Not listening: " + (fb.error || "the port is busy") + ". Try another port.");
    } else {
      line = h("p", { class: "statusline" }, h("span", { class: "dot" }), "Starting");
    }

    function step() {
      var li = h("li");
      for (var i = 0; i < arguments.length; i++) {
        var part = arguments[i];
        li.appendChild(typeof part === "string" ? document.createTextNode(part) : part);
      }
      return li;
    }
    function code(text) { return h("code", { text: text }); }

    return h("div", { class: "card" },
      line,
      h("p", { class: "hint", text: "Mods type !reminder and a message in chat. Firebot passes it to this app and it lands in Reminders with their name on it." }),
      h("ol", { class: "steps" },
        step("In Firebot, open Commands and add a custom command with the trigger ", code("!reminder"), "."),
        step("Under Restrictions, add a Permissions restriction for Moderator and Streamer, so only mods can run it."),
        step("Add the effect HTTP Request. Method ", code("GET"), ", URL: the address below."),
        step("Optional: add a Chat effect that says ", code("Noted for after stream, $user."), ""),
        step("Save, then type ", code("!reminder test"), " in chat. It shows up here within a second.")
      ),
      h("div", { class: "copyfield" },
        h("code", { text: url, tabindex: "0", "aria-label": isDesktop ? "Firebot address" : "Example Firebot address" }),
        isDesktop ? h("button", {
          class: "btn", type: "button",
          onclick: function () { copy(url, "Address copied. Paste it into the HTTP Request effect."); }
        }, icon("copy"), "Copy") : null
      ),
      isDesktop ? null : h("p", { class: "g-note", id: "fb-example-note", text: "This address is only an example and does not work in Firebot. The installed app shows your own address here, with a Copy button. Each install has its own key." }),
      h("div", { class: "rowflex" },
        h("label", { class: "hint", for: "fb-port", text: "Port" }),
        h("input", {
          class: "field port",
          id: "fb-port",
          type: "number",
          min: "1024",
          max: "65535",
          value: String(state.settings.firebotPort),
          "data-fk": "fb-port",
          onchange: function (event) {
            host.dispatch({ type: "settings/set", key: "firebotPort", value: Number(event.target.value) });
            render();
          }
        }),
        h("span", { class: "spacer" }),
        h("button", {
          class: "btn small", type: "button", text: "Send a test reminder",
          onclick: function (event) {
            var button = event.currentTarget;
            button.disabled = true;
            host.sendTest().then(function (result) {
              if (result && result.ok) toast(isDesktop ? "Test arrived. The Firebot link works." : "Test reminder sent through the simulated link.");
              else toast("The test did not arrive: " + ((result && result.error) || "no answer from the listener") + ".");
            }, function () {
              toast("The test did not arrive. Check the port and try again.");
            }).then(function () { button.disabled = false; });
          }
        })
      )
    );
  }

  function remindersAsText() {
    var open = Core.openReminders(state);
    var lines = ["IamDJK reminders, " + dayFmt.format(new Date())];
    if (!open.length) lines.push("Nothing open.");
    open.forEach(function (r) {
      lines.push("- " + (r.urgent ? "[urgent] " : "") + r.text + (r.source === "firebot" ? " (from " + r.from + ")" : ""));
    });
    return lines.join("\n");
  }

  function copy(text, done) {
    var attempt;
    try { attempt = host.copy(text); } catch (e) { attempt = Promise.reject(e); }
    Promise.resolve(attempt).then(function () { toast(done); }, function () {
      toast("Could not copy. Select the text and copy it by hand.");
    });
  }

  function sameButUpdate(a, b) {
    function rest(s) { return JSON.stringify(Object.assign({}, s, { update: null })); }
    return rest(a) === rest(b);
  }

  /* ---------- after-stream recap ---------- */
  function renderRecap() {
    var sheet = $("recap");
    if (!ui.recap) {
      if (!sheet.hidden) { sheet.hidden = true; sheet.textContent = ""; }
      return;
    }
    var open = Core.openReminders(state);
    sheet.hidden = false;
    sheet.textContent = "";
    sheet.appendChild(h("p", { class: "eyebrow", text: "OBS closed " + clock(ui.recap.endedAt) }));
    sheet.appendChild(h("h2", { id: "recap-title", text: "Stream wrapped" }));
    sheet.appendChild(h("p", {
      class: "sheet-sub",
      text: "OBS was open for " + duration(ui.recap.endedAt - ui.recap.startedAt) + ". " +
        (open.length ? plural(open.length, "reminder is", "reminders are") + " still open." : "Nothing left over. Clean slate.")
    }));
    var list = h("div", { class: "sheet-list" });
    open.forEach(function (r) { list.appendChild(reminderRow(r)); });
    sheet.appendChild(list);
    sheet.appendChild(h("div", { class: "sheet-foot" },
      h("button", {
        class: "btn primary", id: "recap-close", type: "button", "data-fk": "recap-close",
        text: open.length ? "Keep the rest for later" : "Close",
        onclick: closeRecap
      })
    ));
  }

  function closeRecap() {
    ui.recap = null;
    render();
  }

  /* ---------- toasts ---------- */
  function toast(text, action) {
    var box = $("toasts");
    var timer;
    var el = h("div", { class: "toast", role: "status" },
      h("p", { text: text }),
      action ? h("button", {
        class: "btn small", type: "button", text: action.label,
        onclick: function () { action.run(); dismiss(); }
      }) : null
    );
    function dismiss() { clearTimeout(timer); el.remove(); }
    box.appendChild(el);
    while (box.children.length > 3) box.firstChild.remove();
    timer = setTimeout(dismiss, action ? 7000 : 3800);
  }

  /* ---------- sound ---------- */
  var audio = null;
  function ping() {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === "suspended") audio.resume();
      var now = audio.currentTime;
      [[880, 0], [1320, 0.09]].forEach(function (note) {
        var osc = audio.createOscillator();
        var gain = audio.createGain();
        osc.type = "sine";
        osc.frequency.value = note[0];
        gain.gain.setValueAtTime(0.0001, now + note[1]);
        gain.gain.exponentialRampToValueAtTime(0.11, now + note[1] + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + note[1] + 0.22);
        osc.connect(gain).connect(audio.destination);
        osc.start(now + note[1]);
        osc.stop(now + note[1] + 0.24);
      });
    } catch (e) { /* no sound device: the toast still shows */ }
  }

  /* ---------- lightning veins behind the status strip ---------- */
  function drawCrackle() {
    var canvas = $("crackle");
    var box = $("status").getBoundingClientRect();
    var w = Math.max(1, Math.round(box.width));
    var hgt = Math.max(1, Math.round(box.height));
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = w * dpr;
    canvas.height = hgt * dpr;
    var ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.shadowColor = "rgba(58, 216, 255, .9)";
    ctx.shadowBlur = 6;

    // Seeded, so the veins are the same every time rather than flickering.
    var seed = 0x0d1c;
    function rand() {
      seed = (seed + 0x6d2b79f5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    function vein(x, y, angle, length, width, depth) {
      var points = [[x, y]];
      var steps = Math.max(3, Math.round(length / 12));
      var segment = length / steps;
      for (var i = 0; i < steps; i++) {
        angle += (rand() - 0.5) * 0.85;
        x += Math.cos(angle) * segment;
        y += Math.sin(angle) * segment;
        points.push([x, y]);
      }
      ctx.lineWidth = width;
      ctx.strokeStyle = "rgba(130, 232, 255, " + (0.3 + 0.35 * width).toFixed(2) + ")";
      ctx.beginPath();
      points.forEach(function (p, i) { if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); });
      ctx.stroke();
      if (depth > 0) {
        for (var b = 0; b < 2; b++) {
          var from = points[1 + Math.floor(rand() * (points.length - 2))];
          vein(from[0], from[1], angle + (rand() < 0.5 ? -1 : 1) * (0.5 + rand() * 0.6), length * (0.3 + rand() * 0.25), width * 0.6, depth - 1);
        }
      }
    }

    [-0.42, -0.1, 0.16, 0.5].forEach(function (angle) {
      vein(54, hgt / 2, angle, w * (0.5 + rand() * 0.45), 1.3, 2);
    });
  }

  /* ---------- host events ---------- */
  function onHostEvent(event) {
    if (event.type === "obs") {
      ui.editing = null;
      $("toasts").textContent = ""; // nothing stale on top of the checklist or the recap
      ui.newPreset = null;
      ui.presetName = null;
      if (event.open) {
        ui.recap = null;
        ui.editList = false;
        ui.view = "checklist";
      } else {
        ui.view = "reminders";
        // "quiet" comes from the desktop app when nobody is looking at the window.
        if (!event.quiet && state.settings.recapOnClose && state.session && state.session.endedAt) {
          ui.recap = { startedAt: state.session.startedAt, endedAt: state.session.endedAt };
          ui.recapFocus = true;
        }
      }
      render();
    } else if (event.type === "reminder-in") {
      ui.lastIn = { from: event.from || "A mod", at: Date.now() };
      if (event.id) {
        ui.freshId = event.id;
        setTimeout(function () { if (ui.freshId === event.id) ui.freshId = null; }, 1200);
      }
      if (state.settings.ping) ping();
      toast(ui.lastIn.from + " sent a reminder: " + event.text);
      render();
    } else if (event.type === "focus-jot") {
      ui.recap = null;
      ui.view = "reminders";
      render();
      $("jot-input").focus();
    } else if (event.type === "view") {
      ui.view = event.view;
      render();
    } else if (event.type === "toast") {
      toast(event.text);
    }
  }

  /* ---------- wiring ---------- */
  function keyFromEvent(event) {
    var m = /^Key([A-Z])$/.exec(event.code) || /^Digit([0-9])$/.exec(event.code) || /^(F[0-9]{1,2})$/.exec(event.code);
    return m ? m[1] : "";
  }

  function wire() {
    document.addEventListener("pointerdown", pointerPressed, true);
    document.addEventListener("pointerup", pointerReleased, true);
    document.addEventListener("pointercancel", pointerReleased, true);
    window.addEventListener("blur", pointerReleased);

    $("jot").addEventListener("submit", function (event) {
      event.preventDefault();
      var input = $("jot-input");
      if (!input.value.trim()) { input.focus(); return; }
      addReminder(input.value, ui.jotUrgent);
      input.value = "";
      ui.jotUrgent = false;
      ui.view = "reminders";
      ui.filter = "all";
      var save = $("jot-save");
      save.textContent = "Saved";
      setTimeout(function () { save.textContent = "Save"; }, 900);
      render();
      input.focus();
    });

    $("jot-urgent").addEventListener("click", function () {
      ui.jotUrgent = !ui.jotUrgent;
      renderChrome();
      $("jot-input").focus();
    });

    var tabs = ["reminders", "checklist", "settings"];
    tabs.forEach(function (name, index) {
      var tab = $("tab-" + name);
      tab.addEventListener("click", function () {
        ui.view = name;
        ui.recording = false;
        render();
      });
      tab.addEventListener("keydown", function (event) {
        var step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        if (!step) return;
        event.preventDefault();
        ui.view = tabs[(index + step + tabs.length) % tabs.length];
        ui.recording = false;
        render();
        $("tab-" + ui.view).focus();
      });
    });

    $("win-min").addEventListener("click", function () {
      if (isDesktop) host.windowAction("minimize");
      else toast("In the Windows app this minimizes the window.");
    });
    $("win-close").addEventListener("click", function () {
      if (isDesktop) host.windowAction("hide");
      else toast("In the Windows app this hides to the system tray. It keeps listening for OBS and Firebot.");
    });

    document.addEventListener("keydown", function (event) {
      if ($("stage").hidden) return; // the guide is showing
      if (ui.recording) {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") { ui.recording = false; render(); return; }
        if (["Control", "Shift", "Alt", "Meta"].indexOf(event.key) >= 0) return;
        var key = keyFromEvent(event);
        var combo = Core.normalizeHotkey((event.ctrlKey ? "Ctrl+" : "") + (event.altKey ? "Alt+" : "") + (event.shiftKey ? "Shift+" : "") + key);
        if (key && combo) {
          ui.recording = false;
          ui.hotkeyError = "";
          host.dispatch({ type: "settings/set", key: "hotkey", value: combo });
        } else {
          ui.hotkeyError = "Use Ctrl+Shift or Alt+Shift with a letter, number or F-key.";
        }
        render();
        return;
      }
      if (event.key === "Escape" && ui.recap) { closeRecap(); return; }
      var typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName || "");
      if (!typing && !event.ctrlKey && !event.altKey && !event.metaKey && (event.key === "n" || event.key === "/")) {
        event.preventDefault();
        $("jot-input").focus();
      }
    }, true);

    if (window.ResizeObserver) new ResizeObserver(drawCrackle).observe($("status"));
    drawCrackle();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(drawCrackle);
  }

  /* ---------- test bench: preview only ---------- */
  var bench = null;
  var quickFloat = null;

  function buildBench() {
    var root = $("bench");
    root.hidden = false;

    var obsLine = h("p");
    var obsBtn = h("button", {
      class: "btn primary", type: "button",
      onclick: function () {
        var opening = !Core.isObsOpen(state);
        host.dispatch({ type: opening ? "obs/opened" : "obs/closed" });
        host.emit({ type: "obs", open: opening });
      }
    });

    var chatLog = h("div", { class: "chatlog", "aria-live": "polite", "aria-label": "Chat" });
    function line(kind, name, text, badge) {
      var p = h("p", { class: "chatline " + kind },
        badge ? h("span", { class: "badge", text: badge }) : null,
        name ? h("b", { text: name }) : null,
        name ? ": " + text : text
      );
      chatLog.appendChild(p);
      chatLog.scrollTop = chatLog.scrollHeight;
    }

    var role = h("select", { class: "field", id: "chat-role", "aria-label": "Who is typing" },
      h("option", { value: "mod", text: "Mod" }),
      h("option", { value: "viewer", text: "Viewer" })
    );
    var name = h("input", { class: "field grow", id: "chat-name", type: "text", maxlength: 25, value: "kestrel_mod", "aria-label": "Chat name" });
    var message = h("input", {
      class: "field grow", id: "chat-msg", type: "text", maxlength: 400,
      value: "!reminder fix the shiny sound alert", "aria-label": "Chat message"
    });
    role.addEventListener("change", function () {
      if (role.value === "viewer" && name.value === "kestrel_mod") name.value = "lurker_42";
      if (role.value === "mod" && name.value === "lurker_42") name.value = "kestrel_mod";
    });

    function send(event) {
      event.preventDefault();
      var text = message.value.trim();
      if (!text) return;
      var who = Core.cleanText(name.value, 25) || (role.value === "mod" ? "kestrel_mod" : "lurker_42");
      var isMod = role.value === "mod";
      line(isMod ? "mod" : "viewer", who, text, isMod ? "MOD" : "");
      var match = /^!reminder(?:\s+([\s\S]*))?$/i.exec(text);
      if (match) {
        if (!isMod) {
          line("sys", "", "Firebot ignored it. The command is for mods only.");
        } else if (!match[1] || !match[1].trim()) {
          line("bot", "Firebot", "Add what to remember, like: !reminder fix the sound alert", "BOT");
        } else {
          var accepted = host.incoming(who, match[1]);
          line("bot", "Firebot", accepted ? "Noted for after stream, " + who + "." : "Already got that one, " + who + ".", "BOT");
        }
      }
      message.value = "";
      message.focus();
    }

    var hotBtn = h("button", { class: "btn", type: "button", onclick: toggleQuick });

    root.appendChild(h("div", { class: "bench-head" },
      h("h2", { text: "Test bench" }),
      h("p", null,
        "This preview fakes OBS and Firebot so you can try every flow. The Windows app listens to the real ones. ",
        h("a", { class: "textlink", href: "#guide", text: "Read the guide" })
      )
    ));
    root.appendChild(h("div", { class: "card" },
      h("h3", { text: "OBS" }),
      obsLine,
      h("div", { class: "rowflex" }, obsBtn)
    ));
    root.appendChild(h("div", { class: "card" },
      h("h3", { text: "Twitch chat" }),
      h("p", { text: "Send !reminder as a mod, then switch to Viewer and watch it get turned away." }),
      chatLog,
      h("form", { class: "chatform", onsubmit: send, autocomplete: "off" },
        h("div", { class: "rowflex" }, role, name),
        h("div", { class: "rowflex" }, message, h("button", { class: "btn primary", type: "submit", text: "Send" }))
      )
    ));
    root.appendChild(h("div", { class: "card" },
      h("h3", { text: "Quick note shortcut" }),
      h("p", { text: "In the Windows app the shortcut works from any program, mid-game included. Here, press the button." }),
      h("div", { class: "rowflex" }, hotBtn)
    ));
    root.appendChild(h("div", { class: "card" },
      h("h3", { text: "Preview data" }),
      h("p", { text: "Notes in this preview stay in this browser. The Windows app saves them to a file on the PC." }),
      h("div", { class: "rowflex" },
        h("button", {
          class: "btn small", type: "button", text: "Load sample notes",
          onclick: function () { resetUi(); host.reset(true); toast("Sample notes loaded"); }
        }),
        h("button", {
          class: "btn small", type: "button", text: "Start empty",
          onclick: function () { resetUi(); host.reset(false); toast("Started empty, as a fresh install would"); }
        })
      )
    ));

    line("sys", "", "Chat connected. Firebot is watching for !reminder.");
    bench = { obsLine: obsLine, obsBtn: obsBtn, hotBtn: hotBtn };
  }

  function resetUi() {
    ui.view = "reminders";
    ui.filter = "all";
    ui.editing = null;
    ui.editList = false;
    ui.newPreset = null;
    ui.presetName = null;
    ui.recap = null;
    ui.lastIn = null;
  }

  function syncBench() {
    if (!bench) return;
    var open = Core.isObsOpen(state);
    bench.obsLine.textContent = open
      ? "OBS is running. Close it to see the after-stream recap."
      : "OBS is closed. Open it to see the app pop up with the checklist.";
    bench.obsBtn.textContent = open ? "Close OBS" : "Open OBS";
    bench.hotBtn.textContent = quickFloat ? "Close the quick note" : "Press " + state.settings.hotkey;
  }

  function toggleQuick() {
    if (quickFloat) { closeQuick(); return; }
    var quick = window.DJKQuick.build({
      onSave: function (text, urgent) {
        addReminder(text, urgent);
        ui.view = "reminders";
        ui.filter = "all";
        render();
      },
      onClose: closeQuick
    });
    quickFloat = h("div", { class: "quick-float" },
      h("p", { class: "quick-caption", text: "Mini window, as the shortcut opens it" }),
      quick.el
    );
    document.body.appendChild(quickFloat);
    quick.focus();
    syncBench();
  }

  function closeQuick() {
    if (!quickFloat) return;
    quickFloat.remove();
    quickFloat = null;
    syncBench();
  }

  /* ---------- guide: preview only ----------
     Two pages share this document: the app with its test bench, and the guide.
     The address picks one (#guide or #app), so a link can open straight on either. */
  function setupGuide() {
    var guide = $("guide-view");
    var stage = $("stage");
    var shown = null;
    var built = false;

    function route() { return window.location.hash === "#guide" ? "guide" : "app"; }

    function show(name) {
      if (name === shown) return;
      shown = name;
      var onGuide = name === "guide";
      if (onGuide && !built) {
        built = true;
        window.DJKGuide.mount(guide, { go: go });
      }
      if (onGuide) {
        closeQuick();
        if (ui.recording) { ui.recording = false; render(); }
      }
      guide.hidden = !onGuide;
      stage.hidden = onGuide;
      [["nav-app", !onGuide], ["nav-guide", onGuide]].forEach(function (link) {
        if (link[1]) $(link[0]).setAttribute("aria-current", "page");
        else $(link[0]).removeAttribute("aria-current");
      });
      window.scrollTo(0, 0);
    }

    function go(name) {
      try {
        if (window.location.hash !== "#" + name) window.location.hash = name;
      } catch (e) { /* the page still switches */ }
      show(name);
    }

    document.addEventListener("click", function (event) {
      var link = event.target.closest ? event.target.closest('a[href="#app"], a[href="#guide"]') : null;
      if (!link) return;
      event.preventDefault();
      go(link.getAttribute("href").slice(1));
    });
    window.addEventListener("hashchange", function () { show(route()); });

    $("topbar").hidden = false;
    show(route());
  }

  /* ---------- preview host: stands in for the Windows app's main process ---------- */
  function createPreviewHost() {
    var STORE = "iamdjk-stream-notes.preview.v1";
    var stateSubs = [];
    var eventSubs = [];
    var statusSubs = [];
    var current = load();
    // A pretend update, so the Updates card can be tried. The numbers are examples.
    var sim = null;
    var simTimer = null;
    resetSim();

    function resetSim() {
      clearTimeout(simTimer);
      clearInterval(simTimer);
      sim = { version: "1.0.0", update: { state: "idle", latest: null, progress: 0, error: null, canInstall: true, updated: false } };
    }

    function statusNow() {
      return {
        firebot: { state: "simulated", port: current.settings.firebotPort },
        hotkey: { ok: true },
        version: sim.version,
        update: Object.assign({}, sim.update)
      };
    }

    function setUpdate(changes) {
      Object.assign(sim.update, changes);
      var now = statusNow();
      statusSubs.forEach(function (cb) { cb(now); });
    }

    function update(name) {
      var up = sim.update;
      if (name === "check") {
        if (up.state === "checking" || up.state === "downloading" || up.state === "installing") return;
        setUpdate({ state: "checking", error: null, progress: 0 });
        simTimer = setTimeout(function () {
          if (sim.version === "1.0.0") setUpdate({ state: "available", latest: "1.1.0" });
          else setUpdate({ state: "current", latest: sim.version });
        }, 900);
      } else if (name === "install") {
        if (up.state !== "available") return;
        setUpdate({ state: "downloading", progress: 0 });
        simTimer = setInterval(function () {
          var next = Math.min(100, sim.update.progress + 6);
          if (next < 100) { setUpdate({ progress: next }); return; }
          clearInterval(simTimer);
          setUpdate({ state: "installing", progress: 100 });
          simTimer = setTimeout(function () {
            sim.version = sim.update.latest;
            setUpdate({ state: "current" });
            api.emit({ type: "toast", text: "Updated to version " + sim.version + ". The installed app closes and opens again at this point." });
          }, 1500);
        }, 110);
      } else if (name === "cancel") {
        if (up.state !== "downloading") return;
        clearInterval(simTimer);
        setUpdate({ state: "available", progress: 0 });
      } else if (name === "page") {
        api.emit({ type: "toast", text: "The installed app opens the download page in your browser." });
      }
    }

    function sample() {
      var now = Date.now();
      var s = Core.defaultState();
      s.settings.firebotKey = "preview-key";
      s.presets.push({
        id: "sample-p2",
        name: "Shiny hunt",
        items: [
          { id: "sample-c1", label: "Camera on?" },
          { id: "sample-c2", label: "Water got?" },
          { id: "sample-c3", label: "Microphone muted?" },
          { id: "sample-c4", label: "Shiny counter reset?" },
          { id: "sample-c5", label: "Shiny sound alert tested?" },
          { id: "sample-c6", label: "Encounter overlay showing?" }
        ]
      });
      s.reminders = [
        { id: "sample1", text: "Fix the shiny sound alert, it did not fire", urgent: true, source: "me", from: null, createdAt: now - 26 * 3600e3, doneAt: null, sessionId: null },
        { id: "sample2", text: "Clip the double shiny from last night", urgent: false, source: "firebot", from: "kestrel_mod", createdAt: now - 25 * 3600e3, doneAt: null, sessionId: null },
        { id: "sample3", text: "Update the link in the !discord command", urgent: false, source: "me", from: null, createdAt: now - 49 * 3600e3, doneAt: null, sessionId: null },
        { id: "sample4", text: "Charge the webcam battery", urgent: false, source: "me", from: null, createdAt: now - 50 * 3600e3, doneAt: now - 30 * 3600e3, sessionId: null }
      ];
      return s;
    }

    function load() {
      try {
        var raw = window.localStorage.getItem(STORE);
        if (raw) return Core.migrate(JSON.parse(raw));
      } catch (e) { /* storage blocked: run from memory */ }
      return sample();
    }

    function save() {
      try { window.localStorage.setItem(STORE, JSON.stringify(current)); } catch (e) { /* fine */ }
    }

    function publish() {
      save();
      stateSubs.forEach(function (cb) { cb(current); });
    }

    var api = {
      kind: "preview",
      getState: function () { return Promise.resolve(current); },
      getStatus: function () { return Promise.resolve(statusNow()); },
      dispatch: function (action) {
        var next = Core.reduce(current, action);
        if (next === current) return;
        current = next;
        publish();
      },
      onState: function (cb) { stateSubs.push(cb); },
      onStatus: function (cb) { statusSubs.push(cb); },
      onEvent: function (cb) { eventSubs.push(cb); },
      emit: function (event) { eventSubs.forEach(function (cb) { cb(event); }); },
      windowAction: function () {},
      update: update,
      copy: function (text) { return navigator.clipboard.writeText(text); },
      sendTest: function () {
        api.incoming("Firebot test", "Test reminder from the Firebot link");
        return Promise.resolve({ ok: true });
      },
      /* A chat reminder arriving, exactly as the real listener hands it over. */
      incoming: function (from, text) {
        var before = current;
        var id = Core.uid("r");
        api.dispatch({ type: "reminder/add", id: id, source: "firebot", from: from, text: text });
        if (current === before) return false;
        var added = current.reminders[0];
        api.emit({ type: "reminder-in", id: added.id, from: added.from, text: added.text });
        return true;
      },
      reset: function (withSamples) {
        current = withSamples ? sample() : Core.defaultState();
        current.settings.firebotKey = "preview-key";
        publish();
        resetSim();
        setUpdate({});
      }
    };
    return api;
  }

  /* ---------- boot ---------- */
  document.body.classList.add(isDesktop ? "desktop" : "preview");
  wire();
  if (!isDesktop) { buildBench(); setupGuide(); }
  host.onState(function (next) { state = next; render(); });
  host.onStatus(function (next) {
    var before = status;
    status = next;
    // Download progress arrives many times a second. Redraw only the card it
    // belongs to, so a half-typed field elsewhere in Settings is left alone.
    var card = $("update-card");
    if (card && !pointerDown && ui.view === "settings" && sameButUpdate(before, next)) {
      keepFocus(function () { card.replaceWith(updateCard()); });
      return;
    }
    render();
  });
  host.onEvent(onHostEvent);
  Promise.all([host.getState(), host.getStatus()]).then(function (loaded) {
    state = loaded[0];
    status = loaded[1] || status;
    render();
    if (isDesktop && status.update && status.update.updated) toast("Updated to version " + status.version + ".");
  });
})();
