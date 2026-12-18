/**
 * The exact-phrase rule, browser side — the twin of Go's internal/search
 * Compile/Find (the server's search); both run
 * tests/fixtures/search-phrase-cases.json. A phrase matches word for word
 * and in order, case ignored, any whitespace run in the query matching any
 * run in the text (Go's \s: tab, newline, form feed, return, space),
 * straight and curly quotes interchangeable.
 *   compile(q) → RegExp (global) | null when q has no words
 *   find(q, text) → [[start, end], …] UTF-16 offsets, in order
 *   nearest(q, text, hint) → [start, end] of the occurrence closest to hint, or null
 */
const WriteSysSearchPhrase = (() => {
  const WS = '[\\t\\n\\f\\r ]+';
  const fold = (w) => w
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/['‘’]/g, "['‘’]")
    .replace(/["“”]/g, '["“”]');

  function compile(q) {
    const words = String(q == null ? '' : q).split(/[\t\n\f\r ]+/).filter(Boolean);
    if (!words.length) return null;
    return new RegExp(words.map(fold).join(WS), 'giu');
  }

  function find(q, text) {
    const re = typeof q === 'string' ? compile(q) : q;
    if (!re) return [];
    re.lastIndex = 0;
    const out = [];
    const s = String(text == null ? '' : text);
    let m;
    while ((m = re.exec(s))) {
      out.push([m.index, m.index + m[0].length]);
      if (!m[0].length) re.lastIndex++;
    }
    return out;
  }

  function nearest(q, text, hint) {
    let best = null;
    find(q, text).forEach((r) => {
      if (!best || Math.abs(r[0] - hint) < Math.abs(best[0] - hint)) best = r;
    });
    return best;
  }

  return { compile, find, nearest };
})();

if (typeof window !== 'undefined') window.WriteSysSearchPhrase = WriteSysSearchPhrase;
if (typeof module !== 'undefined' && module.exports) module.exports = WriteSysSearchPhrase;
