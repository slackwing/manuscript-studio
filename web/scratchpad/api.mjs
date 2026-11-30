/**
 * Scratchpad API layer (split out of editor-core.mjs — CODE_REVIEW_AUG_2026.md
 * §1): apiCall (over the app's one transport — errors carry .status),
 * variationApi, the per-manuscript bookData cache, image
 * upload, and the currentScratchpadId home for newly-created variations
 * (getter/setter — module-boundary state sharing, see the split note in
 * schema.mjs).
 */

// ------------------------------------------------- manuscript data cache

// Per-target-manuscript effective data for Canon views; module-level so
// several sketches targeting one book share fetches within a page.
export const bookData = {
  cache: {},
  async load(manuscriptId, force = false) {
    if (!force && this.cache[manuscriptId]) return this.cache[manuscriptId];
    const p = (async () => {
      const mig = await WriteSysHttp.get(`api/migrations/latest?manuscript_id=${manuscriptId}`);
      const data = await WriteSysHttp.get(`api/migrations/${mig.migration_id}/manuscript`);
      let sugMap = {};
      // Suggestions are "tolerated-but-required": a region placed as a
      // suggestion exists ONLY here, so a silently-empty map turns into a
      // missing-anchor error downstream. Transient failures (rate limiting,
      // parallel-suite contention) were the cause of exactly that race —
      // retry with backoff before falling back to empty.
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const sug = await WriteSysHttp.get(`api/migrations/${mig.migration_id}/suggestions`);
          (sug.suggestions || []).forEach(s => { sugMap[s.sentence_id] = s.text; });
          break;
        } catch (e) {
          if (attempt === 2) break; // give up: enhancement degrades, callers may force-fresh retry
          await new Promise(r => setTimeout(r, 300 * (attempt + 1)));
        }
      }
      return { migration: mig, sentences: data.sentences || [], sugMap };
    })();
    this.cache[manuscriptId] = p;
    p.catch(() => { delete this.cache[manuscriptId]; });
    return p;
  },
};

// ------------------------------------------------------ variation API

// The app's one transport (auth.js WriteSysHttp), looked up at call time so
// module-eval order doesn't matter. Errors are ApiErrors: .status, .data.
export function apiCall(method, url, body) {
  return window.WriteSysHttp.request(method, url, body);
}

// currentScratchpadId: the scratchpad a newly-created variation is homed in. The
// modal sets this when it opens a scratchpad (from #scratchpad=N).
let currentScratchpadId = 0;
export function setCurrentScratchpadId(id) { currentScratchpadId = id | 0; }
// Getter seam (module split): pad-notes.mjs homes new notes here.
export function getCurrentScratchpadId() { return currentScratchpadId; }

// The variation/sketch API — every error carries `.status` (the 409-freeze
// pin and the 401 re-login affordance both switch on it).
export const variationApi = {
  context: (id) => apiCall('GET', `api/variations/${id}`),
  list: (q) => apiCall('GET', `api/variations?q=${encodeURIComponent(q || '')}`),
  createNew: () => apiCall('POST', 'api/sketches', { mode: 'new', scratchpad_id: currentScratchpadId }),
  // Based on a source variation → a new sibling variation (next letter, text copied).
  // No source freezing; the source is left as-is.
  createFrom: (sourceId) => apiCall('POST', 'api/sketches',
    { mode: 'variation', source_variation_id: sourceId, scratchpad_id: currentScratchpadId }),
  // Next-letter variation seeded with raw text — "sketch from placed text".
  createFromText: (sketchId, text) => apiCall('POST', 'api/sketches',
    { mode: 'text', sketch_id: sketchId, text, scratchpad_id: currentScratchpadId }),
  // Suggestion PUT (the book's own primitive) — placement writes region
  // replacements through it, one reviewable suggestion per sentence.
  putSuggestion: (sentenceId, text) => apiCall('PUT', `api/sentences/${encodeURIComponent(sentenceId)}/suggestion`, { text }),
  saveText: (id, text) => apiCall('PUT', `api/variations/${id}`, { text }),
  // ONE lifecycle state (draft | frozen | superseded) — setting frozen or
  // superseded cancels the other (single column server-side).
  setState: (id, state) => apiCall('PUT', `api/variations/${id}/state`, { state }),
  freezeAll: (sketchId) => apiCall('POST', `api/sketches/${sketchId}/freeze-all`),
  link: (sketchId, manuscriptId) => apiCall('PUT', `api/sketches/${sketchId}/link`, { manuscript_id: manuscriptId }),
  canonize: (id, manuscriptId) => apiCall('POST', `api/variations/${id}/canonize`, { manuscript_id: manuscriptId }),
  softDelete: (id) => apiCall('DELETE', `api/variations/${id}`),
  restore: (id) => apiCall('POST', `api/variations/${id}/restore`),
  listDeleted: (q) => apiCall('GET', `api/variations/deleted?q=${encodeURIComponent(q || '')}`),
  home: (id) => apiCall('GET', `api/variations/${id}/home`),
};

// ------------------------------------------------------------ image upload

export async function uploadImage(file) {
  const fd = new FormData();
  fd.append('image', file, file.name || 'image');
  return (await window.WriteSysHttp.post('api/scratchpad-images', fd)).image_id;
}
