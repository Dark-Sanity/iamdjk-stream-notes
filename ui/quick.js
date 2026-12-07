/* IamDJK Stream Notes: the quick-note box.
   In the desktop app this fills a small always-on-top window that the global
   shortcut opens over whatever is on screen. The preview floats the same box
   in the corner of the page. */
(function () {
  "use strict";

  var h = window.DJKDom.h;
  var icon = window.DJKDom.icon;

  /* opts: { onSave(text, urgent), onClose(), logo } */
  function build(opts) {
    var urgent = false;
    var closeTimer = null;

    var text = h("textarea", {
      id: "quick-text",
      maxlength: 300,
      placeholder: "What do you need to remember?",
      "aria-label": "Quick note",
      onkeydown: function (event) {
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          save();
        }
      }
    });

    var flag = h("button", {
      class: "flagbtn",
      type: "button",
      "aria-pressed": "false",
      onclick: function () {
        urgent = !urgent;
        flag.setAttribute("aria-pressed", String(urgent));
        text.focus();
      }
    }, icon("bolt"), "Urgent");

    var saveBtn = h("button", { class: "btn primary small", type: "button", text: "Save", onclick: save });

    var el = h("div", {
      class: "quick",
      role: "dialog",
      "aria-label": "Quick note",
      onkeydown: function (event) {
        if (event.key === "Escape") {
          event.preventDefault();
          close();
        }
      }
    },
      h("div", { class: "quick-head" },
        h("img", { src: opts.logo || "logo.png", alt: "" }),
        h("span", { text: "Quick note" }),
        h("span", { class: "spacer" }),
        h("span", { class: "hint", text: "Esc closes" }),
        h("button", { class: "iconbtn", type: "button", "aria-label": "Close quick note", onclick: close }, icon("x"))
      ),
      text,
      h("div", { class: "quick-foot" },
        flag,
        h("span", { class: "spacer" }),
        h("span", { class: "hint", text: "Enter saves" }),
        saveBtn
      )
    );

    function reset() {
      clearTimeout(closeTimer);
      urgent = false;
      flag.setAttribute("aria-pressed", "false");
      text.value = "";
      saveBtn.textContent = "Save";
      saveBtn.disabled = false;
    }

    function close() {
      reset();
      opts.onClose();
    }

    function save() {
      var value = text.value.replace(/\s+/g, " ").trim();
      if (!value) {
        text.focus();
        return;
      }
      opts.onSave(value, urgent);
      // Hold "Saved" for a beat so he sees it land, then get out of the way.
      saveBtn.textContent = "Saved";
      saveBtn.disabled = true;
      text.value = "";
      closeTimer = setTimeout(close, 450);
    }

    return {
      el: el,
      reset: reset,
      focus: function () { text.focus(); }
    };
  }

  window.DJKQuick = { build: build };
})();
