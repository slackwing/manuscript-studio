/**
 * Mantras (plug-in, 2026-11-29): advice worth re-reading when discouraged.
 * When the feature is on (settings → Plug-ins), the user has a SYSTEM board
 * "Mantras" (every live note tagged "mantra"; 061, un-renamable,
 * un-deletable) — and HOLDING SHIFT fades the whole screen, every pane of a
 * split included, to a veil that shows those notes centred in a forming
 * square (cols = ⌈√n⌉: 1, 1×2, 2+1, 2×2, 3+2, 3×2, 3×2+1 …). Releasing
 * Shift fades it away.
 *
 * Containment, deliberately the opposite of AGENTS.md N16: this is a
 * screen-wide glance, not a pane's dialog. So the veil lives in the SHELL
 * document (window.top) alone; every panel iframe only reports its Shift
 * to the shell. The shell reads the feature flag once (api/features) and
 * again when settings flips it (refresh()).
 *
 * A tap of Shift is typing (capitals, shift-click, shift-arrows). Only a
 * HOLD counts: HOLD_MS with no other key, pointer or wheel in between;
 * anything else cancels until Shift is released. The veil takes no
 * pointer events — it is looked at, never clicked.
 */
(function () {
  const HOLD_MS = 600;
  const IS_SHELL = (() => { try { return window.self === window.top; } catch (e) { return false; } })();
  const shell = () => { try { return window.top.WriteSysMantras || null; } catch (e) { return null; } };

  // ---- the shell's veil ----
  let features = null;   // last api/features payload (shell)
  let veil = null;
  let fetching = null;

  async function loadFeatures() {
    try {
      const r = await fetch('api/features', { credentials: 'same-origin' });
      features = r.ok ? await r.json() : null;
    } catch (e) { features = null; }
    return features;
  }
  const enabled = () => !!(features && features.mantras && features.mantras_board_id);

  function build() {
    if (veil) return veil;
    veil = document.createElement('div');
    veil.id = 'mantras-veil';
    veil.setAttribute('aria-hidden', 'true');
    const grid = document.createElement('div');
    grid.className = 'mantras-grid sticky-note-grid';
    veil.appendChild(grid);
    document.body.appendChild(veil);
    return veil;
  }

  async function fill() {
    const W = window.WriteSysNoteWidget;
    if (!W || !enabled()) return;
    const v = build();
    const grid = v.querySelector('.mantras-grid');
    let notes = [];
    try {
      const r = await fetch('api/boards/' + features.mantras_board_id, { credentials: 'same-origin' });
      if (r.ok) notes = ((await r.json()).notes) || [];
    } catch (e) { notes = []; }
    grid.innerHTML = '';
    grid.style.setProperty('--mv-cols', String(W.squareCols(notes.length)));
    notes.forEach((n) => {
      // The same live note as everywhere (the veil takes no pointer, so it
      // is only looked at — but it IS the note, chips and all).
      const slot = document.createElement('div');
      slot.className = 'mantras-slot';
      grid.appendChild(slot);
      W.mountLiveNote(slot, Object.assign({}, n), {});
    });
    if (!notes.length) {
      const empty = document.createElement('div');
      empty.className = 'mantras-empty';
      empty.textContent = 'No notes tagged mantra';
      grid.appendChild(empty);
    }
  }

  function show() {
    if (!IS_SHELL || !enabled()) return;
    const v = build();
    if (v.classList.contains('on')) return;
    fetching = fill();
    v.classList.add('on');
  }
  function hide() {
    if (!IS_SHELL || !veil) return;
    veil.classList.remove('on');
  }
  async function refresh() {
    if (!IS_SHELL) { const s = shell(); if (s && s !== window.WriteSysMantras) s.refresh(); return; }
    await loadFeatures();
    if (!enabled()) hide();
  }

  // ---- Shift hold, in every document; the shell acts ----
  const act = () => (IS_SHELL ? window.WriteSysMantras : shell());
  let down = false, timer = null, spoiled = false;
  const cancel = () => { clearTimeout(timer); timer = null; spoiled = true; const a = act(); if (a) a.hide(); };
  const release = () => { clearTimeout(timer); timer = null; down = false; spoiled = false; const a = act(); if (a) a.hide(); };
  function onKeyDown(e) {
    if (e.key === 'Shift') {
      if (e.repeat || down) return;
      down = true;
      spoiled = e.ctrlKey || e.altKey || e.metaKey;
      if (spoiled) return;
      timer = setTimeout(() => { timer = null; if (down && !spoiled) { const a = act(); if (a) a.show(); } }, HOLD_MS);
      return;
    }
    if (down) cancel(); // Shift + anything = typing, not a hold
  }
  function onKeyUp(e) { if (e.key === 'Shift') release(); }
  function onOther() { if (down) cancel(); }
  function install() {
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('keyup', onKeyUp, true);
    document.addEventListener('pointerdown', onOther, true);
    document.addEventListener('wheel', onOther, { capture: true, passive: true });
    window.addEventListener('blur', release);
  }

  window.WriteSysMantras = { show, hide, refresh, enabled, HOLD_MS, _features: () => features, _pending: () => fetching };
  install();
  if (IS_SHELL) loadFeatures();
})();
