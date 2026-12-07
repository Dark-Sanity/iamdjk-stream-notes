/* IamDJK Stream Notes: the guide page of the browser preview.
   It explains each part of the app next to the part itself. The samples are
   built from the app's own components and styles, and the checklist, shortcut
   and port come from the app's defaults, so the guide follows the app when
   those change. The Windows app never shows this page. */
(function () {
  "use strict";

  var Core = window.DJKCore;
  var h = window.DJKDom.h;
  var icon = window.DJKDom.icon;
  var SVG = "http://www.w3.org/2000/svg";
  var STORE = "iamdjk-stream-notes.guide-tweaks.v1";

  var defaults = Core.defaultState();
  var HOTKEY = defaults.settings.hotkey;
  var PORT = defaults.settings.firebotPort;
  var CHECKS = defaults.checklist.map(function (c) { return c.label; });
  var MOD = "kestrel_mod";

  var timeFmt = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
  function at(hours, minutes) {
    var d = new Date();
    d.setHours(hours, minutes, 0, 0);
    return timeFmt.format(d);
  }

  /* ---------- samples: the app's own parts, switched off ---------- */
  function quiet(root) {
    Array.prototype.forEach.call(root.querySelectorAll("button, input, textarea, select, a"), function (el) {
      el.tabIndex = -1;
    });
    return root;
  }

  /* A small sample that sits beside a name in a list. */
  function sample(nodes) {
    return quiet(h("span", { class: "legend-sample", "aria-hidden": "true", inert: true }, nodes));
  }

  /* A larger sample with a caption. "flush" runs the parts edge to edge, as in the window. */
  function figure(caption, nodes, flush) {
    var body = h("div", { class: "specimen-body" + (flush ? " flush" : ""), "aria-hidden": "true", inert: true }, nodes);
    return h("figure", { class: "specimen" }, quiet(body), h("figcaption", { text: caption }));
  }

  function button(cls, label, iconName) {
    return h("button", { class: cls, type: "button" }, iconName ? icon(iconName) : null, label || null);
  }

  function pill(open) {
    return h("span", { class: "pill", "data-state": open ? "open" : "closed" },
      h("span", { class: "dot" }), open ? "OBS open" : "OBS closed");
  }

  function ring(fraction, mini) {
    var circ = 2 * Math.PI * 35;
    var svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 76 76");
    ["track", "meter"].forEach(function (name) {
      var circle = document.createElementNS(SVG, "circle");
      circle.setAttribute("class", name);
      circle.setAttribute("cx", "38");
      circle.setAttribute("cy", "38");
      circle.setAttribute("r", "35");
      if (name === "meter") {
        circle.style.strokeDasharray = circ.toFixed(2);
        circle.style.strokeDashoffset = (circ * (1 - fraction)).toFixed(2);
        circle.style.opacity = fraction ? "1" : "0";
      }
      svg.appendChild(circle);
    });
    return h("span", { class: "charge" + (mini ? " mini" : "") }, svg, h("img", { src: "logo.png", alt: "" }));
  }

  function titlebar() {
    return h("div", { class: "titlebar" },
      h("img", { src: "logo.png", alt: "" }),
      h("span", { class: "titlebar-name", text: "IamDJK Stream Notes" }),
      h("span", { class: "spacer" }),
      pill(true),
      button("winbtn", "", "minus"),
      button("winbtn close", "", "x")
    );
  }

  function statusStrip(eyebrow, title, sub, fraction) {
    return h("div", { class: "status", "data-mode": "open" },
      ring(fraction),
      h("div", { class: "status-text" },
        h("p", { class: "eyebrow", text: eyebrow }),
        h("p", { class: "status-title", text: title }),
        h("p", { class: "status-sub", text: sub })
      )
    );
  }

  function linkbar(text) {
    return h("div", { class: "linkbar" },
      h("span", { class: "dot ok" }),
      h("span", { class: "grow", text: text }),
      h("span", { class: "keys", text: HOTKEY + " quick note" })
    );
  }

  function jot(text) {
    return h("div", { class: "jot" },
      h("button", { class: "iconbtn flag", type: "button", "aria-pressed": "false" }, icon("bolt")),
      h("input", { type: "text", value: text, "aria-label": "Sample note" }),
      button("btn primary", "Save")
    );
  }

  function tabs() {
    return h("div", { class: "tabs" },
      h("button", { class: "tab", type: "button", "aria-selected": "true" }, "Reminders ", h("span", { class: "count", text: "3" })),
      h("button", { class: "tab", type: "button", "aria-selected": "false" }, "Pre-stream ", h("span", { class: "count", text: "2/" + CHECKS.length })),
      h("button", { class: "tab push", type: "button", "aria-selected": "false", text: "Settings" })
    );
  }

  /* o: { text, when, urgent, from, done } */
  function row(o) {
    var live = !o.done;
    return h("div", { class: "row" + (o.urgent && live ? " urgent" : "") + (o.done ? " done" : "") },
      h("button", { class: "tick", type: "button", "aria-checked": String(!!o.done) }, icon("check")),
      h("div", null,
        h("p", { class: "row-text", text: o.text }),
        h("div", { class: "row-meta" },
          o.urgent && live ? h("span", { class: "chip hot", text: "Urgent" }) : null,
          o.from ? h("span", { class: "chip", text: "Mod: " + o.from }) : h("span", { text: "You" }),
          h("span", { text: o.when })
        )
      ),
      h("div", { class: "row-actions" },
        live ? h("button", { class: "iconbtn flag", type: "button", "aria-pressed": String(!!o.urgent) }, icon("bolt")) : null,
        live ? button("iconbtn", "", "pencil") : null,
        button("iconbtn danger", "", "trash")
      )
    );
  }

  function chipButton(label, on) {
    return h("button", { class: "chipbtn", type: "button", "aria-pressed": String(!!on), text: label });
  }

  function newPresetChip() {
    return h("button", { class: "chipbtn add", type: "button" }, icon("plus"), "New preset");
  }

  function check(label, on) {
    return h("button", { class: "check", type: "button", "aria-checked": String(!!on) },
      h("span", { class: "box" }, icon("check")),
      h("span", { class: "label", text: label })
    );
  }

  function editRow(label, first) {
    return h("div", { class: "editrow" },
      h("button", { class: "iconbtn", type: "button", disabled: first }, icon("up")),
      button("iconbtn", "", "down"),
      h("input", { class: "field", type: "text", value: label, "aria-label": "Sample check" }),
      button("iconbtn danger", "", "trash")
    );
  }

  function chat(kind, name, text, badge) {
    return h("p", { class: "chatline " + kind },
      badge ? h("span", { class: "badge", text: badge }) : null,
      name ? h("b", { text: name }) : null,
      name ? ": " + text : text
    );
  }

  function quickBox(text) {
    var quick = window.DJKQuick.build({ onSave: function () {}, onClose: function () {} });
    var field = quick.el.querySelector("textarea");
    field.removeAttribute("id");
    field.value = text;
    return quick.el;
  }

  function menuItem(label, keys, checked) {
    return h("p", null,
      h("span", { class: "menu-check" }, checked ? icon("check") : null),
      h("span", { class: "grow", text: label }),
      keys ? h("span", { class: "keys", text: keys }) : null
    );
  }

  function switchSample(on) {
    return h("button", { class: "switch", type: "button", "aria-checked": String(!!on) });
  }

  function code(text) { return h("code", { text: text }); }
  function key(text) { return h("kbd", { text: text }); }
  function tag(text) { return h("span", { class: "tag", text: text }); }

  /* ---------- page furniture ---------- */
  function section(id, title, lede, parts) {
    var name = "guide-" + id;
    return h("section", { class: "g-sec", id: name, "aria-labelledby": name + "-title", "data-key": id },
      h("h2", { id: name + "-title", tabindex: "-1", text: title }),
      lede ? h("p", { class: "g-lede", text: lede }) : null,
      parts
    );
  }

  /* items: [name, explanation (text or nodes), sample nodes, tag text] */
  function legend(items, cls) {
    return h("dl", { class: "legend" + (cls ? " " + cls : "") }, items.map(function (item) {
      return h("div", null,
        h("dt", null, item[2] ? sample(item[2]) : null, item[0], item[3] ? tag(item[3]) : null),
        h("dd", null, item[1])
      );
    }));
  }

  function jump(id) {
    var target = document.getElementById("guide-" + id);
    if (!target) return;
    var calm = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
    var title = target.querySelector("h2");
    if (title) title.focus({ preventScroll: true });
  }

  function more(id, label) {
    return h("button", { class: "textlink", type: "button", text: label, onclick: function () { jump(id); } });
  }

  function tryIt(text) {
    return h("p", { class: "g-try" }, tag("Try it"), text);
  }

  /* ---------- sections ---------- */
  function night() {
    function step(title, text, nodes, id, label) {
      return h("li", null,
        h("div", { class: "night-step" },
          h("h3", null, title, sample(nodes)),
          h("p", null, text),
          more(id, label)
        )
      );
    }
    return section("night", "A stream night, start to finish",
      "The whole idea in five steps. Each one is explained further down.",
      h("ol", { class: "night" },
        step("You open OBS",
          "Stream Notes has been waiting in the system tray since Windows started. It sees OBS start, comes to the front and shows your pre-stream checklist with every tick cleared. If you keep a checklist for each kind of stream, pick tonight's at the top.",
          [pill(true)], "checklist", "More on the checklist"),
        step("You run the checklist",
          "Each tick fills the ring around your logo. Tick the last one and the logo spins once and the window says Ready to go live.",
          [ring(1, true)], "checklist", "More on the checklist"),
        step("You think of something mid-stream",
          "Press the shortcut and a small note box opens over whatever is on screen. Type the note and press Enter. It is saved and the box is gone.",
          [key(HOTKEY)], "quick", "More on the quick note"),
        step("A mod takes a note for you",
          ["They type ", code("!reminder"), " and a message in chat. Firebot passes it to the app and it joins your list with the mod's name on it. Nothing pops up on your screen."],
          [h("span", { class: "chip", text: "Mod: " + MOD })], "mods", "More on mod reminders"),
        step("You close OBS",
          "The app comes back to the front with a recap of every reminder that is still open.",
          [pill(false)], "recap", "More on the recap")
      )
    );
  }

  function windowSection() {
    return section("window", "The window",
      "One narrow window, made to sit beside OBS. Its top and bottom edges tell you what the app can see.",
      h("div", { class: "g-pair" },
        figure("The top and bottom of the window, with OBS open and two checks ticked.", [
          titlebar(),
          statusStrip("Pre-stream check", "2 of " + CHECKS.length + " ready", "OBS opened " + at(19, 42) + ".", 2 / CHECKS.length),
          h("p", { class: "slice-gap", text: "Note bar, tabs and your lists sit in between" }),
          linkbar("Firebot link ready, last from " + MOD + " at " + at(20, 15))
        ], true),
        legend([
          ["OBS light",
            "Green while OBS is running, grey when it is closed. The app checks every few seconds whether OBS is in the list of running programs. OBS needs no plugin, password or setting for this.",
            [pill(true)]],
          ["Minimize and X",
            "The line minimizes the window. The X hides it to the system tray, and the app keeps running there. It still sees OBS open and still takes reminders from your mods.",
            [button("winbtn", "", "minus"), button("winbtn close", "", "x")]],
          ["Logo ring",
            "Fills as you tick the checklist. The line beside it says where you are, such as OBS is closed, 2 of " + CHECKS.length + " ready or Ready to go live. After a stream it shows how many reminders are still open.",
            [ring(2 / CHECKS.length, true)]],
          ["Firebot light",
            "Green when the app is ready to take reminders from Firebot, with the name and time of the last one. Red means something is blocking it, and Settings says what. Your quick-note shortcut is shown at the other end of the same bar.",
            [h("span", { class: "dot ok" })]]
        ])
      )
    );
  }

  function noteBar() {
    return section("notes", "Note bar and tabs",
      "The note bar is always there at the top of the window, whichever tab is open.",
      h("div", { class: "g-pair" },
        figure("The note bar with a note typed in, and the three tabs under it.", [
          jot("Clip the double shiny from last night"),
          tabs()
        ]),
        legend([
          ["Save a note",
            "Type and press Enter, or press Save. The note goes to the top of Reminders. A note can be up to " + Core.MAX_NOTE + " characters.",
            [button("btn primary small", "Save")]],
          ["Urgent bolt",
            "Press it before saving to mark the note urgent. Urgent notes get a red edge and stay at the top of the list.",
            [h("button", { class: "iconbtn flag", type: "button", "aria-pressed": "true" }, icon("bolt"))]],
          ["Jump to the note bar",
            "With the window in front, press N or / and start typing. No mouse needed.",
            [key("N"), key("/")]],
          ["Tabs",
            "Reminders shows how many are still open. Pre-stream shows ticked out of total, such as 2/" + CHECKS.length + ". Settings is on the right.",
            [h("span", { class: "tab" }, h("span", { class: "count", text: "3" }))]]
        ])
      )
    );
  }

  function reminders() {
    return section("reminders", "Reminders",
      "Everything you still need to do, yours and your mods' together. Urgent ones come first, then the newest.",
      h("div", { class: "g-pair" },
        figure("Three open reminders and one finished one.", [
          h("div", { class: "chips" }, chipButton("All 3", true), chipButton("From mods 1"), chipButton("Urgent 1")),
          row({ text: "Fix the shiny sound alert, it did not fire", urgent: true, when: "Today " + at(20, 5) }),
          row({ text: "Clip the double shiny from last night", from: MOD, when: "Today " + at(20, 15) }),
          row({ text: "Update the link in the !discord command", when: "Yesterday " + at(21, 30) }),
          h("div", { class: "disclosure" },
            h("button", { class: "toggle", type: "button", "aria-expanded": "true" }, icon("down"), "Done 1"),
            h("span", { class: "spacer" }),
            button("btn small ghost", "Clear done")
          ),
          row({ text: "Charge the webcam battery", done: true, when: "done Yesterday " + at(18, 2) })
        ]),
        legend([
          ["Circle",
            "Click it when the job is done. The reminder is crossed out and moves under Done. Click it again to bring the reminder back.",
            [h("button", { class: "tick", type: "button", "aria-checked": "true" }, icon("check"))]],
          ["Urgent",
            "A red edge and an Urgent tag. These always sort to the top.",
            [h("span", { class: "chip hot", text: "Urgent" })]],
          ["Who sent it",
            "A blue tag with the mod's name when it came from chat. Your own notes say You. The time it was saved is next to it.",
            [h("span", { class: "chip", text: "Mod: " + MOD })]],
          ["Row buttons",
            "The bolt turns urgent on or off. The pencil lets you fix the wording. The bin deletes the reminder, and an Undo button stays up for a few seconds in case it was a mistake.",
            [button("iconbtn", "", "bolt"), button("iconbtn", "", "pencil"), button("iconbtn", "", "trash")]],
          ["Filters",
            "All, From mods and Urgent buttons appear above the list once there is something to filter.",
            [chipButton("From mods 1", true)]],
          ["Done",
            "Finished reminders fold away at the bottom. Open the group to see them, or press Clear done to delete them all at once. That has an Undo too.",
            [h("span", { class: "disclosure" }, h("button", { class: "toggle", type: "button", "aria-expanded": "false" }, icon("down"), "Done 1"))]]
        ])
      )
    );
  }

  function checklist() {
    return section("checklist", "Pre-stream checklist",
      "The list you run before going live. It opens by itself when OBS starts, and you can keep a separate one for each kind of stream.",
      [
        h("div", { class: "g-pair" },
          h("div", { class: "g-figs" },
            figure("Your checklist just after OBS opens, with two presets and two checks ticked.", [
              h("div", { class: "chips presets" }, chipButton("Default", true), chipButton("Shiny hunt"), newPresetChip()),
              CHECKS.map(function (label, index) { return check(label, index < 2); }),
              h("div", { class: "viewfoot" },
                h("p", { class: "hint", text: "Ticks clear each time OBS opens." }),
                button("btn small ghost", "Untick all"),
                button("btn small", "Edit list", "pencil")
              )
            ]),
            figure("Edit list, where you rename the preset and rename, reorder, remove and add checks.", [
              h("div", { class: "presetname" },
                h("span", { class: "hint", text: "Preset name" }),
                h("input", { class: "field", type: "text", value: "Default", "aria-label": "Sample preset name" })
              ),
              editRow(CHECKS[0], true),
              editRow(CHECKS[1], false),
              h("div", { class: "addrow" },
                h("input", { class: "field", type: "text", placeholder: "Add a check, like Lights on?", "aria-label": "Sample new check" }),
                button("btn", "Add", "plus")
              )
            ])
          ),
          legend([
            ["Tick boxes",
              "Click anywhere on a row to tick it. The rows are large on purpose, so they are easy to hit while you are setting up.",
              [h("span", { class: "check sample-check", "aria-checked": "true" }, h("span", { class: "box" }, icon("check")))]],
            ["Presets",
              "A preset is a saved checklist with a name. Keep one for each kind of stream and click its name to switch to it. Each preset keeps its own checks and its own ticks, and the app remembers the one you used last.",
              [chipButton("Shiny hunt", true)]],
            ["New preset",
              "Makes another checklist. Give it a name, then start from a copy of the one you are on or from an empty list. You can keep up to " + Core.MAX_PRESETS + ".",
              [newPresetChip()]],
            ["All ticked",
              "The ring completes, the logo spins once and a green Ready to go live banner appears.",
              [ring(1, true)]],
            ["Fresh every stream",
              "Ticks clear each time OBS opens, so last night's ticks never carry over. If the app itself restarts while OBS is still open, your ticks are kept."],
            ["Untick all",
              "Clears the ticks on the checklist you are on.",
              [button("btn small ghost", "Untick all")]],
            ["Edit list",
              "Rename any check, move it up or down with the arrows, remove it or add a new one. The preset's name is at the top, and Delete preset is at the bottom once you have more than one. A list holds up to 30 checks and saves as you go.",
              [button("btn small", "Edit list", "pencil")]]
          ])
        ),
        h("p", { class: "g-note", text: "The " + CHECKS.length + " checks shown here are a starting guess. Your real routine is the first thing to send back." }),
        tryIt("On the app tab, press Open OBS in the test bench.")
      ]
    );
  }

  function quick() {
    return section("quick", "Quick note",
      "For the middle of a stream, when the main window is hidden and you have a few seconds.",
      [
        h("div", { class: "g-pair" },
          figure("The quick-note box, as the shortcut opens it.", [quickBox("Fix the shiny sound alert")]),
          legend([
            ["Open it",
              "Works from any program, whether the main window is showing or not. The box opens in the bottom-right corner of the screen your mouse is on, above everything else. Press the shortcut again to put it away.",
              [key(HOTKEY)]],
            ["Save",
              "The note is saved to Reminders and the box closes itself.",
              [key("Enter")]],
            ["Close",
              "Closes the box and clears what you typed. Clicking back into your game hides the box too, and then your half-typed note is still there next time.",
              [key("Esc")]],
            ["Urgent",
              "Marks the note urgent before you save it.",
              [h("button", { class: "flagbtn", type: "button", "aria-pressed": "true" }, icon("bolt"), "Urgent")]]
          ])
        ),
        h("p", { class: "g-note", text: "The box is made to sit above borderless and windowed games. A game running in exclusive fullscreen can still cover it. With Hide from stream capture on, your viewers do not see the box either." }),
        tryIt("On the app tab, press the shortcut button in the test bench.")
      ]
    );
  }

  function mods() {
    return section("mods", "Mods and !reminder",
      "Your mods can add to your list from chat, so you do not have to stop and write things down.",
      [
        h("div", { class: "g-pair" },
          h("div", { class: "g-figs" },
            figure("In chat. A mod's reminder is taken and a viewer's is ignored.", [
              h("div", { class: "chatlog" },
                chat("mod", MOD, "!reminder fix the shiny sound alert", "MOD"),
                chat("bot", "Firebot", "Noted for after stream, " + MOD + ".", "BOT"),
                chat("viewer", "lurker_42", "!reminder make me a mod"),
                chat("sys", "", "Firebot ignored it. The command is for mods only.")
              )
            ]),
            figure("In the app a moment later. A short message, and the reminder in your list.", [
              h("div", { class: "toast" }, h("p", { text: MOD + " sent a reminder: fix the shiny sound alert" })),
              row({ text: "fix the shiny sound alert", from: MOD, when: "Today " + at(20, 15) })
            ])
          ),
          legend([
            ["What a mod types",
              [code("!reminder"), " and then the message. For example ", code("!reminder fix the shiny sound alert"), "."]],
            ["Mods only",
              "The command is limited to moderators and you. That rule is set in Firebot, on the command itself. If a viewer types it, nothing happens."],
            ["What you see",
              "Nothing jumps in front of your game. The reminder joins the list, a short message shows inside the app window, and the Firebot light records who sent it. A sound is available in Settings and starts switched off."],
            ["Chat reply",
              "Optional. Firebot can answer the mod in chat so they know it landed."],
            ["Limits",
              "The same message from the same mod within 15 seconds is saved once. The app takes at most 20 chat reminders a minute and cuts anything past " + Core.MAX_NOTE + " characters."],
            ["Private to your PC",
              "Firebot talks to the app inside your own PC. Nothing is opened to the internet, and the app only accepts messages that carry its private key. That key is part of the address you paste into Firebot."],
            ["Setting it up",
              ["A one-time job in Firebot. Add a ", code("!reminder"), " command, limit it to mods and paste in one address. The steps and your address are in the installed app, in Settings under Firebot, with a Send a test reminder button to prove the link works. The address shown in this preview is only an example."]]
          ])
        ),
        tryIt("On the app tab, send !reminder from the pretend chat in the test bench. Do it as a mod first, then switch to Viewer.")
      ]
    );
  }

  function recap() {
    return section("recap", "After the stream",
      "When OBS closes, the app shows what is left to do.",
      [
        h("div", { class: "g-pair" },
          figure("The recap after a stream with two reminders left.", [
            h("div", { class: "sheet" },
              h("p", { class: "eyebrow", text: "OBS closed " + at(23, 41) }),
              h("h2", { text: "Stream wrapped" }),
              h("p", { class: "sheet-sub", text: "OBS was open for 3 h 59 m. 2 reminders are still open." }),
              h("div", { class: "sheet-list" },
                row({ text: "Fix the shiny sound alert, it did not fire", urgent: true, when: "Today " + at(20, 5) }),
                row({ text: "Clip the double shiny from last night", from: MOD, when: "Today " + at(20, 15) })
              ),
              h("div", { class: "sheet-foot" }, button("btn primary", "Keep the rest for later"))
            )
          ]),
          legend([
            ["When it appears",
              "If any reminders are still open, the window comes to the front with this recap. If nothing is open and the window is hidden, the app stays out of your way."],
            ["What it shows",
              "How long OBS was open, and every reminder that is still open. You can tick them off right there."],
            ["Keep the rest for later",
              "Closes the recap. Nothing is deleted. Open reminders stay in the list until you tick them, across as many streams as it takes.",
              [button("btn primary small", "Keep the rest for later")]]
          ])
        ),
        tryIt("On the app tab, press Open OBS in the test bench and then Close OBS.")
      ]
    );
  }

  function settings() {
    function group(title, items) {
      return h("div", { class: "setgroup" }, h("h3", { class: "group-title", text: title }), legend(items));
    }
    return section("settings", "Settings",
      "What each setting does and how it starts out.",
      h("div", { class: "setgroups" },
        group("With OBS", [
          ["Pop up when OBS opens",
            "Brings the window to the front with the checklist when OBS starts, and holds it on top for about 20 seconds so OBS does not bury it while loading.",
            [switchSample(true)], "Starts on"],
          ["Fresh checklist each stream",
            "Clears the ticks each time OBS opens. Turn it off and ticks stay until you press Untick all.",
            [switchSample(true)], "Starts on"],
          ["Recap when OBS closes",
            "Shows the after-stream recap. Turn it off and the app stays quiet when OBS closes.",
            [switchSample(true)], "Starts on"]
        ]),
        group("Quick note", [
          ["Shortcut",
            "Press Change, then press the new keys. It needs Ctrl+Shift or Alt+Shift with a letter, number or F-key. If another program already uses that combination, the app tells you.",
            [key(HOTKEY)]],
          ["Sound for mod reminders",
            "A soft two-note ping when a mod sends a reminder. It starts off because it plays through desktop audio, so your stream would hear it too.",
            [switchSample(false)], "Starts off"]
        ]),
        group("Window", [
          ["Start with Windows",
            "Starts the app hidden in the system tray when you sign in, so it is already waiting when you open OBS.",
            [switchSample(true)], "Starts on"],
          ["Hide from stream capture",
            "Asks Windows to leave the app's windows out of screen capture, so viewers do not see your notes even if OBS captures the whole monitor. Check it once on your own setup before you rely on it.",
            [switchSample(true)], "Starts on"],
          ["Keep on top",
            "Keeps the main window above other windows all the time.",
            [switchSample(false)], "Starts off"]
        ]),
        group("Firebot", [
          ["Port",
            "The number Firebot uses to reach the app. Leave it alone unless the app says the port is busy.",
            [h("span", { class: "field port sample-field", text: String(PORT) })]],
          ["Send a test reminder",
            "Sends one through the same route Firebot uses. If it shows up in Reminders, the app's side of the link works.",
            [button("btn small", "Send a test reminder")]]
        ]),
        group("Notes", [
          ["Copy open reminders",
            "Copies the open list as plain text, ready to paste into Discord or a doc.",
            [button("btn small", "Copy", "copy")]],
          ["Notes file",
            "Everything is saved to one file on your PC, and Show in folder opens the folder it is in. Nothing is uploaded anywhere.",
            [button("btn small", "Show in folder")]]
        ]),
        group("Updates", [
          ["Check for updates",
            "Asks GitHub whether a newer version is out. The app only checks when you press this, never by itself. The card also shows the version you have.",
            [button("btn small", "Check for updates")]],
          ["Download and install",
            "Shows up when a newer version is out. The app downloads it, closes, installs it and opens again, in about a minute. Your notes, checklists and settings are kept. Best done before or after a stream, because the app is away while it updates.",
            [button("btn primary", "Download and install")]]
        ])
      )
    );
  }

  function tray() {
    return section("tray", "System tray",
      "The app lives next to the Windows clock and is meant to stay running.",
      h("div", { class: "g-pair" },
        figure("The tray icon and its right-click menu.", [
          h("div", { class: "traymock" },
            h("div", { class: "traymenu" },
              menuItem("Open Stream Notes"),
              menuItem("Quick note", HOTKEY),
              menuItem("Pre-stream checklist"),
              h("hr"),
              menuItem("Start with Windows", "", true),
              menuItem("Check for updates"),
              h("hr"),
              menuItem("Quit")
            ),
            h("div", { class: "taskbar" },
              h("img", { src: "logo.png", alt: "" }),
              h("span", { text: at(19, 40) })
            )
          )
        ], true),
        legend([
          ["Click the icon", "Opens the main window."],
          ["Right-click the icon",
            "A short menu with the main window, the quick note, the pre-stream checklist, the Start with Windows switch, Check for updates and Quit."],
          ["Check for updates",
            "Opens Settings and looks for a newer version, the same as the button there."],
          ["Quit",
            "The only way to close the app completely. The X on the window just hides it."],
          ["If you cannot see the icon",
            "Windows may tuck it behind the small arrow next to the clock. Drag it out onto the taskbar to keep it in view."]
        ])
      )
    );
  }

  function preview() {
    function line(name, here, there) {
      return h("div", { class: "compare-row" },
        h("h3", { text: name }),
        h("p", null, h("span", { class: "eyebrow", text: "In this preview" }), here),
        h("p", null, h("span", { class: "eyebrow", text: "On your PC" }), there)
      );
    }
    return section("preview", "Preview and the real app",
      "The app tab is a preview running in your browser. It cannot see your OBS or your chat, so the test bench on that tab stands in for them.",
      h("div", { class: "compare" },
        line("OBS",
          "The Open OBS button in the test bench.",
          "The app notices the real OBS by itself."),
        line("Chat and Firebot",
          "A pretend Twitch chat in the test bench.",
          "Firebot passes on real !reminder messages from your mods."),
        line("Firebot address",
          "An example. It does not work in Firebot.",
          "Your own address, with a key made for your install. Copy it from Settings under Firebot."),
        line("Quick-note shortcut",
          "A button in the test bench opens the box in the corner of the page.",
          HOTKEY + " from any program."),
        line("Window settings",
          "Start with Windows, Hide from stream capture and Keep on top are tagged Windows app. They flip here and do nothing.",
          "They work."),
        line("Minimize and X",
          "Show a short message.",
          "Minimize the window, or hide it to the tray."),
        line("Updates",
          "Pretend. The version numbers are examples and nothing is downloaded.",
          "The app asks GitHub, and installs the newer version when you tell it to."),
        line("Your notes",
          "Saved in this browser only. Load sample notes and Start empty in the test bench reset them.",
          "Saved to a file on your PC.")
      )
    );
  }

  function tweaks() {
    var saved = "";
    try { saved = window.localStorage.getItem(STORE) || ""; } catch (e) { /* storage blocked: the box still works */ }

    var note = h("p", { class: "hint", role: "status", text: "Saved in this browser as you type. Nothing is sent from this page, so press Copy notes and paste them into a message." });
    var box = h("textarea", {
      id: "tweak-notes",
      maxlength: 5000,
      placeholder: "Anything you would change",
      value: saved,
      oninput: function () {
        try { window.localStorage.setItem(STORE, box.value); } catch (e) { /* fine */ }
      }
    });
    var copyBtn = h("button", {
      class: "btn primary", id: "tweak-copy", type: "button", text: "Copy notes",
      onclick: function () {
        var text = box.value.trim();
        if (!text) {
          note.textContent = "Nothing to copy yet. Type your tweaks in the box first.";
          box.focus();
          return;
        }
        function failed() {
          box.focus();
          box.select();
          note.textContent = "Could not copy from here. The text is selected, so press Ctrl+C.";
        }
        try {
          navigator.clipboard.writeText(text).then(function () {
            copyBtn.textContent = "Copied";
            note.textContent = "Copied. Paste it into a message.";
            setTimeout(function () { copyBtn.textContent = "Copy notes"; }, 1800);
          }, failed);
        } catch (e) {
          failed();
        }
      }
    });

    return section("tweaks", "Your tweaks",
      "This is a first version, built on guesses about how you stream. Any of it can change.",
      [
        h("ul", { class: "asklist" },
          h("li", { text: "The checklist. Are those your checks? What is missing, what should go, and in what order?" }),
          h("li", { text: "Presets. Is one checklist per kind of stream the right idea, and is switching quick enough?" }),
          h("li", { text: "The shortcut. Does " + HOTKEY + " clash with a hotkey in OBS, a game, Discord or a Stream Deck?" }),
          h("li", { text: "Mod reminders. Quiet as they are now, or would you rather have a sound or a pop-up?" }),
          h("li", { text: "The recap. Do you want it to come up when OBS closes?" }),
          h("li", { text: "Words, colours and sizes. Is anything hard to read at a glance?" }),
          h("li", { text: "Anything you wish it did." })
        ),
        h("div", { class: "tweakbox" },
          h("label", { for: "tweak-notes", text: "Your notes" }),
          box,
          h("div", { class: "rowflex" }, copyBtn, note)
        )
      ]
    );
  }

  /* ---------- mount ---------- */
  /* opts: { go(name) } switches between the app and the guide. */
  function mount(root, opts) {
    var parts = [
      ["night", "A stream night", night()],
      ["window", "The window", windowSection()],
      ["notes", "Note bar and tabs", noteBar()],
      ["reminders", "Reminders", reminders()],
      ["checklist", "Pre-stream checklist", checklist()],
      ["quick", "Quick note", quick()],
      ["mods", "Mods and !reminder", mods()],
      ["recap", "After the stream", recap()],
      ["settings", "Settings", settings()],
      ["tray", "System tray", tray()],
      ["preview", "Preview and the real app", preview()],
      ["tweaks", "Your tweaks", tweaks()]
    ];

    var links = {};
    var rail = h("nav", { class: "guide-rail", "aria-label": "Guide sections" },
      h("p", { class: "eyebrow", text: "On this page" }),
      parts.map(function (part) {
        links[part[0]] = h("button", { type: "button", text: part[1], onclick: function () { jump(part[0]); } });
        return links[part[0]];
      })
    );

    var hero = h("header", { class: "guide-hero" },
      h("p", { class: "eyebrow", text: "Guide" }),
      h("h1", { text: "How Stream Notes works" }),
      h("p", { class: "guide-lede", text: "Stream Notes is a small Windows app that sits beside OBS. It runs your pre-stream checklist when OBS opens. During the stream it catches the things you need to remember, including the ones your mods send from chat, and it hands you the list when you finish." }),
      h("p", { class: "guide-sub", text: "This page explains every part. The app tab is a working preview, so you can press everything as you read. Nothing you do there touches your PC or your stream." }),
      h("div", { class: "rowflex" },
        h("button", { class: "btn primary", type: "button", text: "Try the app", onclick: function () { opts.go("app"); } }),
        h("button", { class: "btn", type: "button", text: "Jump to your tweaks", onclick: function () { jump("tweaks"); } })
      )
    );

    root.appendChild(h("div", { class: "guide-inner" },
      hero,
      rail,
      h("div", { class: "guide-body" }, parts.map(function (part) { return part[2]; }))
    ));

    /* Mark the section being read in the side list. */
    var waiting = false;
    function mark() {
      waiting = false;
      if (root.hidden) return;
      var current = null;
      parts.forEach(function (part) {
        if (part[2].getBoundingClientRect().top <= 140) current = part[0];
      });
      parts.forEach(function (part) {
        if (part[0] === current) links[part[0]].setAttribute("aria-current", "true");
        else links[part[0]].removeAttribute("aria-current");
      });
    }
    window.addEventListener("scroll", function () {
      if (waiting) return;
      waiting = true;
      window.requestAnimationFrame(mark);
    }, { passive: true });
    mark();
  }

  window.DJKGuide = { mount: mount };
})();
