/* IamDJK Stream Notes: the quick-note window of the Windows app.
   The global shortcut shows it; saving or pressing Esc hides it again. */
(function () {
  "use strict";
  var host = window.djkQuickHost;
  if (!host) return;
  var quick = window.DJKQuick.build({
    onSave: function (text, urgent) { host.save(text, urgent); },
    onClose: function () { host.close(); }
  });
  document.body.appendChild(quick.el);
  host.onShow(function () { quick.focus(); });
  quick.focus();
})();
