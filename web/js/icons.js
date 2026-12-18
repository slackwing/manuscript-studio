// The house icon set — ONE definition per icon, sized at the call site.
// Plain script (loads before everything else); scratchpad modules reach it
// via window.WriteSysIcons since they run in the same document.
// DRY: home.mjs card-del, editor-core sn-trash, note-ref trash and the
// range-delete gutter button all draw THIS trash — never paste a new copy
// (and never an emoji: platform emoji fonts render clipped/off-center).
(function () {
  'use strict';

  const svg = (size, viewBox, attrs, body) =>
    `<svg width="${size}" height="${size}" viewBox="${viewBox}" ${attrs} aria-hidden="true">${body}</svg>`;

  window.WriteSysIcons = {
    // Filled trash can — the standard delete affordance (scratchpad cards,
    // variation widgets, range-delete).
    trash(size) {
      return svg(size, '0 0 16 16', 'fill="currentColor"',
        '<path d="M6.2 1.5h3.6l.5 1.1H13V4H3V2.6h2.7l.5-1.1zM4.1 5.2h7.8l-.55 8.4c-.06.85-.77 1.5-1.62 1.5H6.27c-.85 0-1.56-.65-1.62-1.5L4.1 5.2zm2.35 1.7l.3 6.3h.9l-.25-6.3h-.95zm3.1 0l-.25 6.3h.9l.3-6.3h-.95z"/>');
    },
    // Stroked trash — the lighter variant the sticky-note float uses.
    trashStroke(size) {
      return svg(size, '0 0 20 20', '',
        '<path d="M6 2h8M3 5h14M5 5l1 12h8l1-12M8 8v6M12 8v6" stroke="currentColor" fill="none" stroke-width="1.5" stroke-linecap="round"/>');
    },
    // Magnifying glass — the search row, a search tab.
    search(size) {
      return svg(size, '0 0 16 16', 'fill="none" stroke="currentColor" stroke-linecap="round"',
        '<circle cx="6.8" cy="6.8" r="4.6" stroke-width="1.7"/><path d="M10.3 10.3l4 4" stroke-width="1.9"/>');
    },
    // Chain link — manuscript chips and variation link buttons.
    link(size) {
      return svg(size, '0 0 16 16', 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"',
        '<path d="M6.2 9.8l3.6-3.6"/><path d="M7.3 4.3l1.4-1.4a2.75 2.75 0 013.9 3.9l-1.4 1.4"/><path d="M8.7 11.7l-1.4 1.4a2.75 2.75 0 01-3.9-3.9l1.4-1.4"/>');
    },
    // Sparkles — "new variation from this" (the widget toolbars' mark).
    sparkles(size) {
      return svg(size, '0 0 20 20', 'fill="currentColor"',
        '<path d="M8 1.6l1.35 3.45L12.8 6.4 9.35 7.75 8 11.2 6.65 7.75 3.2 6.4l3.45-1.35z"/><path d="M14.8 9.4l.85 2.15 2.15.85-2.15.85-.85 2.15-.85-2.15-2.15-.85 2.15-.85z"/><path d="M8.4 13.6l.65 1.65 1.65.65-1.65.65-.65 1.65-.65-1.65-1.65-.65 1.65-.65z"/>');
    },
    // Go-to arrow (↗): the margin glyph of placed regions — click = go to
    // the sketch. (Same mark the widget toolbars use for go-there.)
    goto(size) {
      return svg(size, '0 0 20 20', 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"',
        '<path d="M6 14L14 6M8.5 5.5H14.5V11.5"/>');
    },
    // Copy — two stacked sheets (range-select copy).
    copy(size) {
      return svg(size, '0 0 16 16', 'fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"',
        '<rect x="5.2" y="5.2" width="8.6" height="8.6" rx="1.4"/><path d="M10.8 5.2V3.6c0-.77-.63-1.4-1.4-1.4H3.6c-.77 0-1.4.63-1.4 1.4v5.8c0 .77.63 1.4 1.4 1.4h1.6"/>');
    },
    // Plus — the insert affordances. DRAWN, not a font glyph: a text "+"
    // sits wherever the fallback font puts it (off-center in a circle on
    // some machines, 2026-10-18); geometry centers exactly everywhere.
    plus(size) {
      return svg(size, '0 0 16 16', 'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"',
        '<path d="M8 3v10M3 8h10"/>');
    },
    // Gear — manuscript settings (book chrome + landing cards).
    gear(size) {
      return svg(size, '0 0 16 16', '',
        '<path fill="currentColor" d="M8 4.75a3.25 3.25 0 100 6.5 3.25 3.25 0 000-6.5zM6.5 8a1.5 1.5 0 113 0 1.5 1.5 0 01-3 0z"/><path fill="currentColor" d="M9.4 1l.35 1.8c.4.14.78.33 1.13.55l1.73-.63 1.4 2.42-1.38 1.17a5.6 5.6 0 010 1.38l1.38 1.17-1.4 2.42-1.73-.63c-.35.22-.73.41-1.13.55L9.4 13H6.6l-.35-1.8a5.6 5.6 0 01-1.13-.55l-1.73.63L2 8.86l1.38-1.17a5.6 5.6 0 010-1.38L2 5.14l1.4-2.42 1.73.63c.35-.22.73-.41 1.13-.55L6.6 1h2.8z" fill-rule="evenodd" opacity="0.85"/>');
    },
    // Checklist — daily tasks (book chrome + landing cards).
    dailyTasks(size) {
      return svg(size, '0 0 16 16', '',
        '<path fill="currentColor" d="M5.2 3.2 3.4 5 2.3 3.9l.8-.8.3.3 1-1zM7 3.5h7v1.2H7zM5.2 8 3.4 9.8 2.3 8.7l.8-.8.3.3 1-1zM7 8.3h7v1.2H7zM5.2 12.8l-1.8 1.8-1.1-1.1.8-.8.3.3 1-1zM7 13.1h7v1.2H7z"/>');
    },
    // Star — points (the note's ★ score button, settings' "earns points").
    star(size) {
      return svg(size, '0 0 20 20', '',
        '<path d="M10 2.5l2.3 4.7 5.2.75-3.75 3.65.9 5.15L10 14.3l-4.65 2.45.9-5.15L2.5 7.95l5.2-.75z" stroke="currentColor" fill="none" stroke-width="1.4" stroke-linejoin="round"/>');
    },
    // Eye — hide a note from your view; slashed = hidden (note bottom row,
    // settings' note actions).
    eye(size) {
      return svg(size, '0 0 20 20', 'fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"',
        '<path d="M1.8 10S5 4.5 10 4.5 18.2 10 18.2 10 15 15.5 10 15.5 1.8 10 1.8 10Z"/><circle cx="10" cy="10" r="2.6"/>');
    },
    eyeOff(size) {
      return svg(size, '0 0 20 20', 'fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"',
        '<path d="M1.8 10S5 4.5 10 4.5 18.2 10 18.2 10 15 15.5 10 15.5 1.8 10 1.8 10Z"/><circle cx="10" cy="10" r="2.6"/><path d="M3.5 3.5l13 13"/>');
    },
    // Check — a done/copied acknowledgement.
    check(size) {
      return svg(size, '0 0 16 16', 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"',
        '<path d="M3.2 8.4l3.1 3.1 6.5-6.7"/>');
    },
    // Speech bubble with three dots — suggested edits (the chrome's
    // "go to the first suggested edit").
    chat(size) {
      return svg(size, '0 0 16 16', 'fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"',
        '<path d="M2.6 2.6h10.8c.72 0 1.3.58 1.3 1.3v5.6c0 .72-.58 1.3-1.3 1.3H7.2L4 13.4v-2.6H2.6c-.72 0-1.3-.58-1.3-1.3V3.9c0-.72.58-1.3 1.3-1.3z"/>'
        + '<circle cx="5.3" cy="6.8" r=".95" fill="currentColor" stroke="none"/><circle cx="8" cy="6.8" r=".95" fill="currentColor" stroke="none"/><circle cx="10.7" cy="6.8" r=".95" fill="currentColor" stroke="none"/>');
    },
    // Bell curve over a baseline — the attention envelope (its red/green
    // plots are curves over the page).
    bellCurve(size) {
      return svg(size, '0 0 16 16', 'fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"',
        '<path class="ic-fill" d="M1.5 13.2C4.3 13.2 5.9 3.2 8 3.2s3.7 10 6.5 10z" fill="currentColor" fill-opacity=".22" stroke="none"/>'
        + '<path d="M1.5 13.2C4.3 13.2 5.9 3.2 8 3.2s3.7 10 6.5 10"/><path d="M1.5 13.5h13"/>');
    },
    // Quality — one bar per zone, grown in from the right edge (the Quality
    // view toggle; quality.js draws the real bands).
    quality(size) {
      const bar = (x, y) => `<rect class="ic-fill" x="${x}" y="${y}" width="${14.5 - x}" height="2.2" rx=".6" fill="currentColor" fill-opacity=".22"/>`;
      return svg(size, '0 0 16 16', 'fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"',
        bar(2.5, 2.2) + bar(8.5, 6.9) + bar(5, 11.6) + '<path d="M14.5 1v14"/>');
    },
    // Diamond — the beacon / marker glyph (marker-symbols' default shape,
    // same 9:13 proportion), as the markers view toggle.
    diamond(size) {
      return svg(size, '0 0 16 16', 'fill="currentColor"',
        '<path d="M8 1.5 12.5 8 8 14.5 3.5 8z"/>');
    },
    // Split pane — a frame with a center seam (the tab strip's split button).
    splitPane(size) {
      return svg(size, '0 0 16 16', 'fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"',
        '<rect x="1.7" y="2.7" width="12.6" height="10.6" rx="1.5"/><path d="M8 2.7v10.6"/>');
    },
  };

  // Static markup names its icon (<button data-icon="gear">) instead of
  // pasting the SVG — filled here, once, as this script loads (after the
  // markup it serves) and again for anything parsed later.
  const hydrate = (root) => (root || document).querySelectorAll('[data-icon]:empty').forEach((el) => {
    const draw = window.WriteSysIcons[el.dataset.icon];
    if (draw) el.innerHTML = draw(parseInt(el.dataset.iconSize, 10) || 13);
  });
  window.WriteSysIcons.hydrate = hydrate;
  hydrate();
  if (document.readyState !== 'complete') document.addEventListener('DOMContentLoaded', () => hydrate());
})();
