/* IamDJK Stream Notes: the few DOM helpers the main window and the
   quick-note window share. Text always goes in through textContent, so a
   reminder typed by a mod in chat can never become markup. */
(function () {
  "use strict";

  var SVG = "http://www.w3.org/2000/svg";

  var ICONS = {
    check: { d: "M3.5 8.6l3 3 6-7.2" },
    bolt: { d: "M9.4 1.2 3.2 9.1h3.9l-1 5.7 6.7-8.3H8.7z", fill: true },
    pencil: { d: "M11.2 2.4l2.4 2.4-8 8-3.1.7.7-3.1z" },
    trash: { d: "M2.8 4.5h10.4M6.4 4.5V2.9h3.2v1.6M4.4 4.5l.6 8.6h6l.6-8.6" },
    up: { d: "M4 10l4-4 4 4" },
    down: { d: "M4 6l4 4 4-4" },
    x: { d: "M4 4l8 8M12 4l-8 8" },
    minus: { d: "M3.5 8h9" },
    plus: { d: "M8 3v10M3 8h10" },
    copy: { d: "M5.5 5.5v-2h7v7h-2M3.5 5.5h7v7h-7z" }
  };

  function append(el, child) {
    if (child == null || child === false) return;
    if (Array.isArray(child)) child.forEach(function (c) { append(el, c); });
    else el.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }

  /* h("button", { class: "btn", onclick: fn, text: "Save" }, child, ...) */
  function h(tag, props) {
    var el = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (key) {
        var value = props[key];
        if (value == null || value === false) return;
        if (key === "class") el.className = value;
        else if (key === "text") el.textContent = value;
        else if (key === "value") el.value = value;
        else if (key === "disabled" || key === "hidden") el[key] = true;
        else if (key.slice(0, 2) === "on") el.addEventListener(key.slice(2), value);
        else el.setAttribute(key, value === true ? "" : String(value));
      });
    }
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }

  function icon(name) {
    var spec = ICONS[name];
    var svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("class", "icon");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    var path = document.createElementNS(SVG, "path");
    path.setAttribute("d", spec.d);
    if (spec.fill) {
      svg.setAttribute("fill", "currentColor");
    } else {
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "1.6");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
    }
    svg.appendChild(path);
    return svg;
  }

  window.DJKDom = { h: h, icon: icon };
})();
