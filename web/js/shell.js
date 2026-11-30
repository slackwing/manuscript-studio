// The one way a page reaches the shell (shell review F15). home.html is the
// shell; every other page runs as a panel iframe inside it, or standalone in
// its own window. A page never touches window.top itself — it asks
// WriteSysShell, which answers from the shell's own objects when framed and
// does the standalone thing otherwise. tests/test-one-shell-bridge.js keeps
// window.top out of every other file. Loads first, before tabs.mjs.
window.WriteSysShell = (function () {
  const top = (() => {
    try { return window.top !== window.self ? window.top : null; } catch (e) { return null; }
  })();
  // A global of the shell document — this one, when there is no shell above.
  const get = (name) => {
    try { return (top || window)[name] || null; } catch (e) { return null; } // a cross-origin parent
  };
  const tabs = () => get('WriteSysTabs');

  return {
    // This page is a panel inside the shell.
    embedded: !!top,
    get,
    // A link to a page the shell hosts becomes a tab move; false when the
    // caller should navigate itself.
    route(href, opts) {
      const T = tabs();
      try { return !!(T && T.route(href, opts)); } catch (e) { return false; }
    },
    rename(kind, id, name) {
      const T = tabs();
      if (T && T.rename) T.rename(kind, id, name);
    },
    // Close a tab; false when there is no shell to close it in.
    close(kind, id) {
      const T = tabs();
      if (!T || !T.close) return false;
      T.close(kind, id);
      return true;
    },
    // Turn a pad into a tab; false when there is no shell.
    openPad(id, name) {
      const T = tabs();
      if (!T || !T.openPad) return false;
      T.openPad(id, name);
      return true;
    },
    // Where the reader is in a panel, for the shell's URL (a framed page only).
    rememberAt(kind, id, sentenceId) {
      if (!top) return;
      const T = tabs();
      if (T && T.rememberAt && T.keyFor) T.rememberAt(T.keyFor(kind, id), sentenceId);
    },
    // The landing behind every panel refetches (a setting changed what it shows).
    reloadHome() {
      const H = get('WriteSysHome');
      if (H && H.reload) H.reload();
    },
    // Where a page-covering overlay mounts in THIS document — its pane, never
    // the screen (N16): Home's pane layer in the shell, the body in a panel or
    // a standalone page. This document's WriteSysTabs, not the shell's.
    paneRoot() {
      const T = window.WriteSysTabs;
      return (T && T.paneRoot) ? T.paneRoot() : document.body;
    },
    // Leave for another page — the whole window, not just this panel.
    navigate(href) {
      try { (top || window).location.href = href; } catch (e) { window.location.href = href; }
    },
  };
})();
