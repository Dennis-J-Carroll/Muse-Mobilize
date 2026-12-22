// Search and highlighting must agree on what counts as the same word, so both fold text here.

/** Letters that NFKD does not decompose; folded to their closest ASCII spelling. */
const FOLD_MAP: Record<string, string> = { 'ø': 'o', 'æ': 'ae', 'œ': 'oe', 'ß': 'ss', 'ł': 'l', 'đ': 'd', 'þ': 'th', 'ð': 'd', 'ı': 'i', 'ς': 'σ', '’': "'", '‘': "'", 'ʼ': "'" };

/**
 * Case- and diacritic-folded text. map[k] is the original index of the
 * character that produced folded char k, so folded ranges map back to the
 * original with text.slice(map[s], map[e]). map.length === folded.length + 1.
 */
export function foldText(text: string): { text: string; map: Int32Array } {
  // ASCII fast path: one unit per char, so the map is the identity.
  if (!/[^\x00-\x7f]/.test(text)) {
    const identity = new Int32Array(text.length + 1);
    for (let k = 0; k <= text.length; k++) identity[k] = k;
    return { text: text.toLowerCase(), map: identity };
  }
  let folded = '';
  const map: number[] = [];
  let i = 0;
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    let piece: string;
    if (code < 128) piece = code >= 65 && code <= 90 ? ch.toLowerCase() : ch;
    else piece = foldChar(ch);
    folded += piece;
    for (let u = 0; u < piece.length; u++) map.push(i);
    i += ch.length;
  }
  map.push(text.length);
  return { text: folded, map: Int32Array.from(map) };
}

/** Memoized fold of one non-ASCII code point. Bounded so a hostile corpus cannot grow it without limit. */
const FOLD_CHAR = new Map<string, string>();
function foldChar(ch: string): string {
  let out = FOLD_CHAR.get(ch);
  if (out === undefined) {
    out = [...ch.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '')].map((c) => FOLD_MAP[c] ?? c).join('');
    if (FOLD_CHAR.size >= 50_000) FOLD_CHAR.clear();
    FOLD_CHAR.set(ch, out);
  }
  return out;
}

/** Same text as foldText(text).text, without building the offset map. */
export function foldPlain(text: string): string {
  return text.replace(/[A-Z]+|[^\x00-\x7f]+/g, (run) => {
    if (run.charCodeAt(0) < 128) return run.toLowerCase();
    let out = ''; for (const ch of run) out += foldChar(ch);
    return out;
  });
}
