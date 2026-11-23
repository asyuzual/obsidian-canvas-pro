/**
 * Level-of-detail policy: how a card's title is laid out on screen.
 *
 * Pure functions only. Sizes are in screen pixels; callers divide by the
 * canvas scale to get sizes in canvas coordinates.
 */

/** Smallest title size we draw, in screen px. */
export const MIN_FONT_PX = 11;
/** Largest title size we draw, in screen px. */
export const MAX_FONT_PX = 22;
/** Cards smaller than this on screen get no title. */
export const MIN_CARD_PX = 32;
/** Most lines a title may wrap to. */
export const MAX_LINES = 4;

/** Must match line-height in styles.css. */
export const LINE_HEIGHT = 1.25;
/** Left and right padding, as a share of the font size. The title is
 * centred vertically, so it needs no top or bottom padding. */
export const PADDING = 0.3;
/** Share of the card the title may use, leaving a margin. */
const USABLE = 0.9;
/** Wrapped lines are never perfectly even; assume some waste. */
const WRAP_WASTE = 1.15;

export interface TitleLayout {
  fontPx: number;
  /** lines to clamp to; longer titles end with an ellipsis */
  lines: number;
}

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

/**
 * Lays out a card's title, or returns `null` when the card is too small on
 * screen to label.
 *
 * Tries 1 to MAX_LINES lines and keeps the one with the biggest font that
 * fits both the card's width and height. The font shrinks as you zoom out,
 * like Heptabase, but never below MIN_FONT_PX: past that the title is cut
 * to the lines that fit, with an ellipsis.
 */
export function titleLayout(
  cardWidth: number,
  cardHeight: number,
  scale: number,
  title: string,
): TitleLayout | null {
  const w = cardWidth * scale * USABLE;
  // Line height already leaves room above and below the text, so the
  // whole height is usable.
  const h = cardHeight * scale;
  // A single line still reads when the card is a little shorter than its
  // line box; only the empty leading gets clipped.
  if (!title || w < MIN_CARD_PX || h < MIN_FONT_PX * 1.05) {
    return null;
  }

  const len = Math.max(visualLength(title), 2);
  let best: TitleLayout | null = null;
  for (let lines = 1; lines <= MAX_LINES; lines++) {
    const perLine = lines === 1 ? len : (len / lines) * WRAP_WASTE;
    const byWidth = w / (perLine + 2 * PADDING);
    const byHeight = h / (lines * LINE_HEIGHT);
    const font = Math.min(byWidth, byHeight, MAX_FONT_PX);
    if (font >= MIN_FONT_PX && (!best || font > best.fontPx + 0.5)) {
      best = {fontPx: font, lines};
    }
  }
  if (best) return best;

  // Nothing fits at the smallest size: use it, with as many lines as the
  // height allows, and let the ellipsis cut the rest.
  const lines = Math.floor((h / MIN_FONT_PX - 2 * PADDING) / LINE_HEIGHT);
  return {fontPx: MIN_FONT_PX, lines: Math.max(1, Math.min(lines, MAX_LINES))};
}
