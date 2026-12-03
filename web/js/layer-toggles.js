/**
 * View toggles — row 3 of the manuscript chrome (2026-11-25; until then
 * the statistics pane's "markers · attention · footnotes" row):
 *
 *   [◆ markers] [∩ attention] [quality] [1 footnotes]
 *
 * Markers / footnotes: the renderer owns the state and re-paginates
 * without the hidden layer (renderer.setLayerHidden; markers start OFF,
 * footnotes on). Attention: the touch counterpart of holding Tab
 * (ATTENTION_PLAN.md §5) — click pins the envelope on, click again
 * releases. Quality pins the zone bands (quality.js) the same way; the two
 * are exclusive — pinning one releases the other. Same gates as before:
 * markers only for eyes that can see a marker glyph; attention and quality
 * only with see-attention. While a layer reflows or an overlay is still
 * building the button sits disabled with a spinner (same width — the row
 * never re-wraps).
 */
const WriteSysLayerToggles = {
  el: null,

  init() {
    this.el = document.getElementById('layer-button-container');
    if (!this.el) return;
    document.addEventListener('ms:attention-rebuilt', () => this.refresh());
    document.addEventListener('ms:quality-rebuilt', () => this.refresh());
    // Either view's pin can release the other: keep both buttons honest.
    document.addEventListener('ms:attention-pinned', () => this.syncPinned());
    document.addEventListener('ms:quality-pinned', () => this.syncPinned());
    document.addEventListener('ms:layers-reflowed', () => this.sync());
    document.addEventListener('ms:session-restored', () => this.refresh());
    this.refresh();
  },

  refresh() {
    if (!this.el) return;
    const R = window.WriteSysRenderer;
    const A = window.WriteSysAttention;
    const Act = window.WriteSysActions;
    const I = window.WriteSysIcons || {};
    const icon = (name, size) => (typeof I[name] === 'function' ? I[name](size) : '');
    const attnDenied = window.currentSession && !(Act && Act.has(Act.currentManuscriptId(), 'see-attention'));
    const attnReady = !!(A && A._pages && A._pages.length);
    const attnOn = !!(A && A.pinned);
    const Q = window.WriteSysQuality;
    const qualReady = !!(Q && Q.built); // built — with or without zones
    const qualOn = !!(Q && Q.pinned);
    const H = window.WriteSysRenderHTML;
    const mkDenied = window.currentSession && !(H && (H.canSeeMarkers() || H.canSeeCommandGlyphs()));
    const hidden = (R && R.hiddenLayers) || {};
    const reflowing = (R && R.reflowingLayers) || {};
    const layer = (kind, body, title) =>
      `<button type="button" id="mc-${kind}" class="mc-btn mc-toggle" data-layer="${kind}" title="${title}" aria-label="${title}"`
      + ` aria-pressed="${!hidden[kind]}"${reflowing[kind] ? ' disabled' : ''}>${body}</button>`;
    const attn = attnDenied ? ''
      : `<button type="button" id="mc-attention" class="mc-btn mc-toggle" title="Attention" aria-label="Attention"`
      + ` aria-pressed="${attnOn}"${attnReady ? '' : ' disabled'}>${icon('bellCurve', 14)}</button>`;
    const qual = attnDenied ? ''
      : `<button type="button" id="mc-quality" class="mc-btn mc-toggle" title="Quality" aria-label="Quality"`
      + ` aria-pressed="${qualOn}"${qualReady ? '' : ' disabled'}>${icon('quality', 14)}</button>`;
    this.el.innerHTML = (mkDenied ? '' : layer('markers', icon('diamond', 12), 'Markers'))
      + attn
      + qual
      + layer('footnotes', '<span class="mc-num">1</span>', 'Footnotes');
    this.wire();
  },

  wire() {
    const R = window.WriteSysRenderer;
    const attn = this.el.querySelector('#mc-attention');
    if (attn) attn.addEventListener('click', () => window.WriteSysAttention.togglePinned());
    const qual = this.el.querySelector('#mc-quality');
    if (qual) qual.addEventListener('click', () => window.WriteSysQuality.togglePinned());
    if (!R) return;
    this.el.querySelectorAll('.mc-toggle[data-layer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.layer;
        const hide = !R.hiddenLayers[kind];
        btn.setAttribute('aria-pressed', String(!hide));
        R.setLayerHidden(kind, hide);
        this.sync();
      });
    });
  },

  syncPinned() {
    if (!this.el) return;
    const pressed = (id, on) => {
      const b = this.el.querySelector(id);
      if (b) b.setAttribute('aria-pressed', String(on));
    };
    pressed('#mc-attention', !!(window.WriteSysAttention && window.WriteSysAttention.pinned));
    pressed('#mc-quality', !!(window.WriteSysQuality && window.WriteSysQuality.pinned));
  },

  // Disabled + spinner while the layer's re-pagination runs.
  sync() {
    const R = window.WriteSysRenderer;
    if (!this.el || !R) return;
    this.el.querySelectorAll('.mc-toggle[data-layer]').forEach((btn) => {
      btn.disabled = !!R.reflowingLayers[btn.dataset.layer];
    });
  },
};

if (typeof window !== 'undefined') {
  window.WriteSysLayerToggles = WriteSysLayerToggles;
  document.addEventListener('DOMContentLoaded', () => WriteSysLayerToggles.init());
}
