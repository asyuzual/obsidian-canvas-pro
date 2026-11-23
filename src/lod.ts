/**
 * Level-of-detail policy: what a card shows, and how big, at each zoom.
 *
 * Below `readScale`, the zoom where Obsidian's own card text becomes
 * readable, the plugin draws each card itself: its title, and its summary
 * when there is room. Above it, Obsidian shows the full content.
 *
 * - Title size depends only on the zoom, so every card's title is the same
 *   size, unless a long title has to shrink to fit whole on its card.
 * - It never shrinks as you zoom in: it rises smoothly from MIN_FONT_PX
 *   when zoomed far out to about the size of Obsidian's own headings at
 *   `readScale`, so handing over to Obsidian does not make titles jump
 *   smaller either. Relative to the cards, titles grow as you zoom out.
 * - Group titles are a size larger than card titles.
 *
 * Pure functions only. Sizes are in screen pixels; callers divide by the
 * canvas scale to get sizes in canvas coordinates.
 */

/** Smallest text the plugin draws, in screen px. */
export const MIN_FONT_PX = 11;
/** Card title size at `readScale`: about an Obsidian h3 there. */
export const TITLE_AT_READ_PX = 17;
/** Obsidian's body text counts as readable from this size, in screen px. */
export const READABLE_PX = 12;
/** Group titles are this much bigger than card titles. */
export const GROUP_SCALE = 1.4;
/** Group titles squeezed by what is above them stop shrinking here. */
export const GROUP_MIN_FONT_PX = 13;
/** Height a group title takes, as a share of its font size. */
export const GROUP_LINE_BOX = 1.45;
/** Most lines a card title may wrap to. */
export const MAX_LINES = 4;
/** Most lines of summary under a title. */
export const MAX_SUMMARY_LINES = 6;

/** Must match line-height in styles.css. */
export const LINE_HEIGHT = 1.15;
export const SUMMARY_LINE_HEIGHT = 1.35;
/** Space between title and summary, as a share of the summary size. */
export const SUMMARY_GAP = 0.35;
/** Card label padding, as a share of the title size. */
export const PAD_X = 0.5;
export const PAD_Y = 0.15;

/** Zoom from which Obsidian's card text is readable, for a note text size
 * of `baseFontPx`. */
export function readScaleFor(baseFontPx: number): number {
  return READABLE_PX / (baseFontPx > 0 ? baseFontPx : 16);
}

/** How far along from zoomed far out (0) to `readScale` (1). */
function progress(scale: number, readScale: number): number {
  return Math.min(1, Math.max(0, scale / readScale));
}

/** Screen size of every card title at this zoom. */
export function cardFontPx(scale: number, readScale = 0.75): number {
  return (
    MIN_FONT_PX + (TITLE_AT_READ_PX - MIN_FONT_PX) * progress(scale, readScale)
  );
}

/** Screen size of card summaries at this zoom. */
export function summaryFontPx(scale: number, readScale = 0.75): number {
  return MIN_FONT_PX + (READABLE_PX - MIN_FONT_PX) * progress(scale, readScale);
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

/** CJK characters, runs of other non-space characters, runs of spaces. */
const TOKENS = /[⺀-￿]|[^\s⺀-￿]+|\s+/gu;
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

export interface TitleLayout {
  fontPx: number;
  /** lines to clamp to; longer titles end with an ellipsis */
  lines: number;
  /** lines the title actually takes, at most `lines` */
  usedLines: number;
  /** top and bottom padding, in screen px */
  padY: number;
  /**
   * How much of the title fits: 1 or more means all of it. Below that the
   * title is cut, and the renderer may hide it in favour of the group
   * title.
   */
  fits: number;
}

/**
 * Lays out a card's title, top-left like a note card, or returns `null`
 * when the card is too small on screen to label.
 *
 * The size is cardFontPx, the same for every card, unless the whole title
 * would not fit at that size: then it is shrunk until it does, down to
 * MIN_FONT_PX. Past that the title is clamped to the lines the card can
 * hold and ends with an ellipsis.
 */
export function cardTitleLayout(
  cardWidth: number,
  cardHeight: number,
  scale: number,
  title: string,
  readScale = 0.75,
): TitleLayout | null {
  if (!title) return null;
  const w = cardWidth * scale;
  const h = cardHeight * scale;
  const linesAt = (f: number) =>
    Math.min(MAX_LINES, Math.floor((h - 2 * PAD_Y * f) / (LINE_HEIGHT * f)));
  const lineEmAt = (f: number) => (w - 2 * PAD_X * f) / f;
  const wholeAt = (f: number) =>
    linesAt(f) >= 1 && wrapLineCount(title, lineEmAt(f)) <= linesAt(f);

  let font = cardFontPx(scale, readScale);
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
  const needed = wrapLineCount(title, lineEmAt(font));
  return {
    fontPx: font,
    lines,
    usedLines: Math.min(lines, needed),
    padY,
    fits: lines / needed,
  };
}

export interface CardLayout {
  title: TitleLayout;
  /** present when the summary has room for at least one line */
  summary?: {fontPx: number; lines: number};
}

/**
 * Lays out a card: its title, and under it as much of its summary as the
 * card has room for.
 */
export function cardLayout(
  cardWidth: number,
  cardHeight: number,
  scale: number,
  title: string,
  summary: string | undefined,
  readScale = 0.75,
): CardLayout | null {
  const t = cardTitleLayout(cardWidth, cardHeight, scale, title, readScale);
  if (!t) return null;
  if (!summary || t.fits < 1) return {title: t};
  const f = summaryFontPx(scale, readScale);
  const used =
    2 * t.padY + t.usedLines * LINE_HEIGHT * t.fontPx + SUMMARY_GAP * f;
  const lines = Math.min(
    MAX_SUMMARY_LINES,
    Math.floor((cardHeight * scale - used) / (SUMMARY_LINE_HEIGHT * f)),
  );
  return lines >= 1 ? {title: t, summary: {fontPx: f, lines}} : {title: t};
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
  readScale = 0.75,
): number | null {
  const wanted = cardFontPx(scale, readScale) * GROUP_SCALE;
  const font = Math.min(
    wanted,
    Math.max(GROUP_MIN_FONT_PX, roomAbovePx / GROUP_LINE_BOX),
  );
  return groupWidth * scale < 3 * font ? null : font;
}
