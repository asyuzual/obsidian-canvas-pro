/**
 * Level-of-detail policy: how titles are sized when the canvas is zoomed
 * out, in the style of Heptabase.
 *
 * - Every card title at a given zoom has the same size, unless a long title
 *   has to shrink to fit whole on its card.
 * - Zoom is split into tiers. Within a tier, titles shrink with the canvas
 *   like everything else; at each tier boundary they jump back up, so they
 *   grow relative to the cards as you zoom out and stay readable on screen
 *   (between MIN_FONT_PX and MIN_FONT_PX / TIER_RATIO).
 * - Group titles follow the same tiers, a size larger than card titles.
 *
 * Pure functions only. Sizes are in screen pixels; callers divide by the
 * canvas scale to get sizes in canvas coordinates.
 */

/** Smallest title size, in screen px. */
export const MIN_FONT_PX = 11;
/** Card titles never get bigger than this, in screen px. */
export const MAX_FONT_PX = 20;
/** Zoom where the first tier ends. */
export const TIER_TOP = 0.2;
/** Each tier spans this zoom ratio (so titles jump by 1 / TIER_RATIO). */
export const TIER_RATIO = 2 / 3;
/** Group titles are this much bigger than card titles. */
export const GROUP_SCALE = 1.4;
/** Group titles squeezed by what is above them stop shrinking here. */
export const GROUP_MIN_FONT_PX = 13;
/** Height a group title takes, as a share of its font size. */
export const GROUP_LINE_BOX = 1.45;
/** Most lines a card title may wrap to. */
export const MAX_LINES = 4;

/** Must match line-height in styles.css. */
export const LINE_HEIGHT = 1.2;
/** Card label padding, as a share of the font size. */
export const PAD_X = 0.5;
export const PAD_Y = 0.25;

/**
 * Rough width of a string in ems: CJK and other wide characters count as 1,
 * everything else as 0.55.
 */
export function visualLength(s: string): number {
  let len = 0;
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0;
    len += code >= 0x2e80 ? 1 : 0.55;
  }
  return len;
}

/** Lower zoom bound of the tier that `scale` falls in. */
export function tierFloor(scale: number): number {
  if (scale >= TIER_TOP) return TIER_TOP;
  // Smallest k with TIER_TOP * TIER_RATIO^k <= scale. The epsilon keeps a
  // scale exactly on a boundary in the tier above it.
  const k = Math.ceil(Math.log(scale / TIER_TOP) / Math.log(TIER_RATIO) - 1e-9);
  return TIER_TOP * Math.pow(TIER_RATIO, k);
}

/** Screen size of every card title at this zoom. */
export function cardFontPx(scale: number): number {
  return Math.min(MAX_FONT_PX, (MIN_FONT_PX * scale) / tierFloor(scale));
}

export interface TitleLayout {
  fontPx: number;
  /** lines to clamp to; longer titles end with an ellipsis */
  lines: number;
  /** top and bottom padding, in screen px */
  padY: number;
  /**
   * How much of the title fits: 1 or more means all of it. Below that the
   * title is cut, and the renderer may hide it in favour of the group
   * title.
   */
  fits: number;
}

/** CJK characters, runs of other non-space characters, runs of spaces. */
const TOKENS = /[\u2e80-\uffff]|[^\s\u2e80-\uffff]+|\s+/gu;
/** Width of a space, in ems. */
const SPACE_EM = 0.3;

/**
 * How many lines `text` takes when wrapped greedily into lines `lineEm`
 * ems wide, the way the browser does: CJK characters break anywhere, Latin
 * words only between words unless a word alone is wider than a line.
 */
export function wrapLineCount(text: string, lineEm: number): number {
  if (!(lineEm > 0)) return Infinity;
  let lines = 1;
  let used = 0;
  for (const token of text.match(TOKENS) ?? []) {
    if (/^\s+$/.test(token)) {
      if (used > 0) used += SPACE_EM * token.length;
      continue;
    }
    const w = visualLength(token);
    if (used > 0 && used + w > lineEm + 1e-9) {
      lines++;
      used = 0;
    }
    if (w > lineEm) {
      // A word wider than a line is broken anywhere.
      const extra = Math.ceil(w / lineEm - 1e-9) - 1;
      lines += extra;
      used = w - extra * lineEm;
    } else {
      used += w;
    }
  }
  return lines;
}

/**
 * Lays out a card's title, top-left like a note card, or returns `null`
 * when the card is too small on screen to label.
 *
 * The size is the tier size, the same for every card, unless the whole
 * title would not fit at that size: then it is shrunk until it does, down
 * to MIN_FONT_PX. Past that the title is clamped to the lines the card can
 * hold and ends with an ellipsis.
 */
export function cardTitleLayout(
  cardWidth: number,
  cardHeight: number,
  scale: number,
  title: string,
): TitleLayout | null {
  if (!title) return null;
  const w = cardWidth * scale;
  const h = cardHeight * scale;
  const linesAt = (f: number) =>
    Math.min(MAX_LINES, Math.floor((h - 2 * PAD_Y * f) / (LINE_HEIGHT * f)));
  const lineEmAt = (f: number) => (w - 2 * PAD_X * f) / f;
  const wholeAt = (f: number) =>
    linesAt(f) >= 1 && wrapLineCount(title, lineEmAt(f)) <= linesAt(f);

  let font = cardFontPx(scale);
  while (font > MIN_FONT_PX && !wholeAt(font)) font -= 0.5;
  font = Math.max(font, MIN_FONT_PX);

  if (lineEmAt(font) < 2) return null; // not even two characters
  let padY = PAD_Y * font;
  let lines = linesAt(font);
  if (lines < 1) {
    // One line still reads when the card is a little shorter than its
    // line box: drop the padding and centre it.
    if (h < 0.9 * LINE_HEIGHT * font) return null;
    lines = 1;
    padY = Math.max(0, (h - LINE_HEIGHT * font) / 2);
  }
  const fits = lines / wrapLineCount(title, lineEmAt(font));
  return {fontPx: font, lines, padY, fits};
}

/**
 * Screen size of a group title, or `null` when the group is too narrow on
 * screen to hold a few characters of it.
 *
 * `roomAbovePx` is the free space between the group's top edge and the
 * nearest thing above it, on screen. The title shrinks to fit there, but
 * not below a size that still stands out; past that it overlaps.
 */
export function groupTitleFontPx(
  groupWidth: number,
  scale: number,
  roomAbovePx = Infinity,
): number | null {
  const wanted = cardFontPx(scale) * GROUP_SCALE;
  const font = Math.min(
    wanted,
    Math.max(GROUP_MIN_FONT_PX, roomAbovePx / GROUP_LINE_BOX),
  );
  return groupWidth * scale < 3 * font ? null : font;
}
