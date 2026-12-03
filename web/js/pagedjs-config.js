// Registers the WriteSys Paged.js handler. This file loads AFTER Paged.js in
// index.html; ordering doesn't matter because setupPagedJS polls every 100ms
// until the Paged global exists, then registers exactly once. The only hard
// requirement is that registration lands before the first `new
// Paged.Previewer()` (renderer.js renderManuscript) — renders are async and
// start well after DOMContentLoaded, which the poll comfortably beats.

(function() {
  function setupPagedJS() {
    if (typeof Paged === 'undefined') {
      setTimeout(setupPagedJS, 100);
      return;
    }

    class WriteSysHandler extends Paged.Handler {
      constructor(chunker, polisher, caller) {
        super(chunker, polisher, caller);
      }

      // Paged.js fires this INSIDE preview(), while the previous page tree
      // is still in the document — so nothing here may measure or walk the
      // pages. The passes run from window.WriteSysPostPagination, which the
      // renderer calls once the old tree is gone (reader review F1–F4: the
      // footnote count, the attention timeline and phone scaling used to
      // walk both trees).
      afterRendered(pages) {
        console.log(`Paged.js rendered ${pages.length} pages`);
      }
    }

    Paged.registerHandlers(WriteSysHandler);

    // The post-pagination passes, in order, on the ONE page tree left after
    // the renderer's swap (renderer.js renderManuscript). Ends by bumping
    // body[data-paginated] — the signal tests (waitForPagination) and
    // anything else wait on — so it means "rendered and every pass done".
    window.WriteSysPostPagination = function () {
      // No quote pass here: the page HTML is curled before pagination
      // (renderer.js) and the outline curls its own labels. Curling
      // document.body rewrote every text node on each render — an open
      // pad editor's included.

      if (window.WriteSysRenderer) {
        window.WriteSysRenderer.applyResponsiveScaling();
      }

      // Attention envelope (ATTENTION_PLAN.md): pre-generate the
      // per-page overlays from the FINAL geometry — after scaling, so
      // harvested rects normalize consistently.
      if (window.WriteSysAttention) {
        window.WriteSysAttention.rebuild();
      }
      // Zone bands (quality.js), from the same final geometry.
      if (window.WriteSysQuality) {
        window.WriteSysQuality.rebuild();
      }

      // Suppress the folio (page number) on title/part divider pages: a
      // page whose content is a &title or &part heading is a book-style
      // blank divider and must carry no number. We tag such pages so CSS can
      // hide their @bottom-right folio (paged.js renders the number into a
      // .pagedjs_margin-bottom-right box per page).
      document.querySelectorAll('.pagedjs_page').forEach(page => {
        const content = page.querySelector('.pagedjs_page_content');
        if (content && content.querySelector('.cmd-part, .cmd-title')) {
          page.classList.add('no-folio');
        }
      });

      // Footnotes: number the calls and bodies by the book's policy
      // (FOOTNOTES_PLAN.md — footnotes.js), from the FINAL page order.
      if (window.WriteSysFootnotes) window.WriteSysFootnotes.relabel();

      // Re-bind handlers on the new spans. (Inter-sentence spaces live in
      // .sent-sp separator SPANS baked in at render time — elements survive
      // pagination, so no post-hoc space insertion that would re-wrap
      // already-fragmented pages.)
      const pagedContent = document.querySelector('.pagedjs_pages');
      if (pagedContent && window.WriteSysRenderer) {
        window.WriteSysRenderer.setupSentenceHover();
        window.WriteSysRenderer.addRainbowBars();
        if (window.WriteSysImportScratchpad) window.WriteSysImportScratchpad.refresh();
        if (window.WriteSysSuggestions && window.WriteSysSuggestions.markStaleSentences) window.WriteSysSuggestions.markStaleSentences();
        if (window.WriteSysHistory && window.WriteSysRenderer.currentMigrationID) {
          window.WriteSysHistory.loadHistory(window.WriteSysRenderer.currentMigrationID);
        }
        // Deep link from the landing Notes grid: #note-sentence=<sid>
        // scrolls to the noted sentence and opens its notes — once per
        // hash after a render; a kept-alive panel gets NEW hashes from
        // the tabs link router, followed on hashchange (below).
        followNoteDeepLink(false);
      }

      document.body.dataset.paginated =
        String((parseInt(document.body.dataset.paginated || '0', 10) || 0) + 1);
    };
    console.log('WriteSys Paged.js handler registered');
  }

  setupPagedJS();
})();

// #note-sentence=<sid> deep link: scroll to the sentence and open its
// notes. After a render it runs once per hash (re-renders must not yank
// the scroll back); on hashchange it always runs — the tabs link router
// sets a live panel's hash (or re-dispatches hashchange for the same one)
// when a note card is clicked again.
function followNoteDeepLink(force) {
  const R = window.WriteSysRenderer;
  const m = (window.location.hash || '').match(/[#&]note-sentence=([^&]+)/);
  if (!R || !m) return;
  if (!force && R._noteDeepLinkDone === window.location.hash) return;
  R._noteDeepLinkDone = window.location.hash;
  const sid = decodeURIComponent(m[1]);
  setTimeout(() => {
    R.scrollToSentence(sid);
    const frag = document.querySelector(`.sentence[data-sentence-id="${sid}"]`);
    if (frag && window.WriteSysNotes) frag.click(); // opens the note panel for that sentence
  }, 300);
}
window.addEventListener('hashchange', () => {
  if (document.querySelector('.pagedjs_page')) followNoteDeepLink(true);
});
