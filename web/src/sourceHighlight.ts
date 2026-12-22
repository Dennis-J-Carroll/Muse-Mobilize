import { foldPlain, foldText } from '../../shared/fold-text';

export interface HighlightPart { text: string; match: boolean }

/**
 * Splits text around every occurrence of needle, ignoring case and accents the
 * way Sources search does. Joining the parts always gives back the original text.
 */
export function splitHighlight(text: string, needle: string): HighlightPart[] {
  const wanted = foldPlain(needle.trim());
  if (!wanted) return [{ text, match: false }];
  const { text: folded, map } = foldText(text);
  const parts: HighlightPart[] = [];
  let cursor = 0;
  let at = folded.indexOf(wanted);
  while (at !== -1) {
    let end = at + wanted.length;
    // One letter can fold to several (æ → ae); never end a mark inside it.
    while (end < folded.length && map[end] === map[end - 1]) end += 1;
    if (map[at] > cursor) parts.push({ text: text.slice(cursor, map[at]), match: false });
    parts.push({ text: text.slice(map[at], map[end]), match: true });
    cursor = map[end];
    at = folded.indexOf(wanted, end);
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), match: false });
  return parts;
}
