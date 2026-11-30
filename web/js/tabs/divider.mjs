// The split's divider. The seam moves freely from edge to edge. A pane's
// content scales down with it until a 480 px floor, then holds that width and is
// pushed off its screen edge (chrome.css: the left pane slides left, the
// right pane right); within SNAP of an edge the divider magnets shut and
// parks there as a visible handle (html.ms-split-edge-*) to pull the pane
// back. The knobs: the 480 px floor is chrome.css; SNAP is here.
import { readSplit, writeSplit } from './layout-store.mjs';

const SNAP = 140; // px — closer than this to a screen edge, the divider magnets shut

export function setEdgeClasses(pct) {
  document.documentElement.classList.toggle('ms-split-edge-left', pct <= 0.01);
  document.documentElement.classList.toggle('ms-split-edge-right', pct >= 99.99);
}

// Present while split, gone otherwise. onSettled: the divider moved (a drag
// ended, a double-click centred it) — lay out again.
export function ensureDivider(split, onSettled) {
  let d = document.getElementById('ms-split-divider');
  if (!split) { if (d) d.remove(); return; }
  if (d) return;
  let pending = null;
  d = document.createElement('div');
  d.id = 'ms-split-divider';
  d.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try { d.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointers can't capture */ }
    // Iframes swallow pointermove — they are frozen for the drag's duration.
    document.documentElement.classList.add('ms-divider-drag');
    pending = null;
  });
  d.addEventListener('pointermove', (e) => {
    if (!document.documentElement.classList.contains('ms-divider-drag')) return;
    let px = Math.min(Math.max(e.clientX, 0), window.innerWidth);
    if (px < SNAP) px = 0; else if (px > window.innerWidth - SNAP) px = window.innerWidth;
    pending = (px / window.innerWidth) * 100;
    document.documentElement.style.setProperty('--split-x', pending + 'vw');
    setEdgeClasses(pending);
  });
  d.addEventListener('pointerup', () => {
    document.documentElement.classList.remove('ms-divider-drag');
    const s = readSplit();
    writeSplit({ right: s.right, dividerPct: pending === null ? s.dividerPct : pending });
    pending = null;
    onSettled();
  });
  d.addEventListener('dblclick', () => {
    writeSplit({ right: readSplit().right, dividerPct: 50 });
    onSettled();
  });
  document.body.appendChild(d);
}
