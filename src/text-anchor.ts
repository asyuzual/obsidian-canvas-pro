import type {CellRange} from './table-context';

export type Point = [number, number];
type Box = [x: number, y: number, width: number, height: number];
export type ToLocal = (x: number, y: number) => Point | null;

export interface TextAnchor {
  quote: string;
  prefix: string;
  suffix: string;
  offset: number;
  box: Box;
  rows: number;
  // Minimum distinguishing context on the left, right, or both sides.
  guard?: [number, number, number];
}

const CONTEXT = 64;

// Array.every skips holes, which would permit missing guard or box entries.
function tuple(
  value: unknown,
  length: number,
  valid: (n: number) => boolean,
): value is number[] {
  if (!Array.isArray(value) || value.length !== length) return false;
  for (const n of value) if (typeof n !== 'number' || !valid(n)) return false;
  return true;
}

export function isTextAnchor(value: unknown): value is TextAnchor {
  const a = value as Partial<TextAnchor> | null;
  return !!(
    a &&
    typeof a.quote === 'string' &&
    a.quote.length &&
    typeof a.prefix === 'string' &&
    a.prefix.length <= CONTEXT &&
    typeof a.suffix === 'string' &&
    a.suffix.length <= CONTEXT &&
    (a.guard === undefined ||
      tuple(
        a.guard,
        3,
        n => Number.isInteger(n) && n >= 1 && n <= CONTEXT + 1,
      )) &&
    Number.isSafeInteger(a.offset) &&
    a.offset! >= 0 &&
    Number.isSafeInteger(a.rows) &&
    a.rows! > 0 &&
    tuple(a.box, 4, Number.isFinite) &&
    a.box[2] > 0 &&
    a.box[3] > 0
  );
}

interface Run {
  node: Text;
  start: number;
  // DOM offsets for each UTF-16 code unit in the whitespace-independent quote.
  offsets?: number[];
  length: number;
}

function union(a: Box, b: Box): Box {
  const x = Math.min(a[0], b[0]);
  const y = Math.min(a[1], b[1]);
  return [
    x,
    y,
    Math.max(a[0] + a[2], b[0] + b[2]) - x,
    Math.max(a[1] + a[3], b[1] + b[3]) - y,
  ];
}

function overlaps(a: Box, b: Box) {
  return (
    a[0] <= b[0] + b[2] &&
    b[0] <= a[0] + a[2] &&
    a[1] <= b[1] + b[3] &&
    b[1] <= a[1] + a[3]
  );
}

function loopBox(points: Point[]): Box | undefined {
  if (points.length < 5) return;
  let box: Box = [points[0][0], points[0][1], 0, 0];
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const [x, y] = points[i];
    const next = points[(i + 1) % points.length];
    box = union(box, [x, y, 0, 0]);
    area +=
      (x - points[0][0]) * (next[1] - points[0][1]) -
      (y - points[0][1]) * (next[0] - points[0][0]);
  }
  const [, , w, h] = box;
  const first = points[0];
  const last = points[points.length - 1];
  if (
    !w ||
    !h ||
    Math.abs(area) < 0.62 * w * h ||
    Math.hypot((last[0] - first[0]) / w, (last[1] - first[1]) / h) > 0.55
  )
    return;
  return box;
}

/** An underline may be drawn in either direction and wobble slightly.
 * Reject strokes that double back or are primarily vertical. */
function underlineBox(points: Point[]): Box | undefined {
  if (points.length < 2) return;
  let box: Box = [points[0][0], points[0][1], 0, 0];
  let travel = 0;
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i];
    box = union(box, [x, y, 0, 0]);
    travel += Math.abs(x - points[i - 1][0]);
  }
  const span = Math.abs(points[points.length - 1][0] - points[0][0]);
  if (
    !span ||
    span < box[2] * 0.85 ||
    travel > box[2] * 1.4 ||
    box[3] > box[2] * 0.4
  )
    return;
  return box;
}

function inside(x: number, y: number, polygon: Point[]) {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [ax, ay] = polygon[i];
    const [bx, by] = polygon[j];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax)
      hit = !hit;
  }
  return hit;
}

type Quote = Omit<TextAnchor, 'rows' | 'box'>;

function* occurrences(text: string, quote: string) {
  if (!quote) return;
  for (
    let pos = text.indexOf(quote);
    pos >= 0;
    pos = text.indexOf(quote, pos + 1)
  )
    yield pos;
}

function matchingLeft(text: string, pos: number, prefix: string) {
  let length = 0;
  while (
    length < prefix.length &&
    pos > length &&
    text[pos - 1 - length] === prefix[prefix.length - 1 - length]
  )
    length++;
  return length;
}

function matchingRight(text: string, pos: number, suffix: string) {
  let length = 0;
  while (length < suffix.length && text[pos + length] === suffix[length])
    length++;
  return length;
}

function context(text: string, pos: number, anchor: Quote): Point {
  return [
    matchingLeft(text, pos, anchor.prefix),
    matchingRight(text, pos + anchor.quote.length, anchor.suffix),
  ];
}

/** Remember how much context distinguishes the circled copy from all other
 * copies. If that copy is deleted, the remaining ones cannot inherit its ink. */
export function describeQuote(text: string, start: number, end: number) {
  const selector: Quote = {
    quote: text.slice(start, end),
    offset: start,
    prefix: text.slice(Math.max(0, start - CONTEXT), start),
    suffix: text.slice(end, end + CONTEXT),
  };
  let guard: TextAnchor['guard'];
  for (const pos of occurrences(text, selector.quote)) {
    if (pos === start) continue;
    const [l, r] = context(text, pos, selector);
    guard ??= [1, 1, 1];
    guard[0] = Math.max(guard[0], l + 1);
    guard[1] = Math.max(guard[1], r + 1);
    guard[2] = Math.max(guard[2], Math.min(l, r) + 1);
    // An indistinguishable copy maximizes all three thresholds.
    if (l === selector.prefix.length && r === selector.suffix.length) break;
  }
  if (guard) selector.guard = guard;
  return selector;
}

function distinguished({guard}: Quote, left: number, right: number) {
  return (
    !guard ||
    left >= guard[0] ||
    right >= guard[1] ||
    Math.min(left, right) >= guard[2]
  );
}

export function locateText(text: string, anchor: Quote): number | undefined {
  const {prefix, quote, suffix} = anchor;
  if (!quote || !distinguished(anchor, prefix.length, suffix.length)) return;
  // Complete contexts are precisely the candidates with the maximum score.
  // Check overlapping occurrences too. A tie must remain ambiguous.
  // Legacy comments lack context. Every occurrence ties, regardless of
  // quote length, so the second match already proves ambiguity.
  const block = prefix + quote + suffix;
  const first = text.indexOf(block);
  if (first >= 0)
    return text.indexOf(block, first + 1) < 0
      ? first + prefix.length
      : undefined;
  if (!prefix && !suffix) return;
  let best: number | undefined;
  let score = -1;
  for (const pos of occurrences(text, anchor.quote)) {
    const [left, right] = context(text, pos, anchor);
    if (!distinguished(anchor, left, right)) continue;
    const current = left + right;
    if (
      !current &&
      (prefix || suffix) &&
      (prefix || pos !== 0) &&
      (suffix || pos + quote.length !== text.length)
    )
      continue;
    if (current > score) {
      best = pos;
      score = current;
    } else if (current === score) {
      best = undefined;
    }
  }
  // Adjacent identical words can leave the surviving word at the old offset.
  // If the old neighbours now touch, the deletion explains the text better.
  if (
    anchor.guard &&
    score >= 0 &&
    score < prefix.length + suffix.length &&
    text.includes(prefix + suffix)
  )
    return;
  return best;
}

type TextSpan = readonly [start: number, end: number];

/** Geometry can change with no text edits. Keep only the current card text
 * and weakly held selectors. Never cache DOM ranges or pixel coordinates. */
export class TextLookup {
  private text = '';
  private entries = new WeakMap<
    Quote,
    Omit<Quote, 'offset'> & {span?: TextSpan}
  >();

  locate(text: string, anchor: Quote): TextSpan | undefined {
    if (text !== this.text) {
      this.entries = new WeakMap();
      this.text = text;
    }
    const {quote, prefix, suffix, guard} = anchor;
    const previous = this.entries.get(anchor);
    // Compare immutable strings directly. Snapshot the three mutable guard
    // thresholds so a reused anchor can still invalidate a previous match.
    if (
      previous &&
      previous.quote === quote &&
      previous.prefix === prefix &&
      previous.suffix === suffix &&
      previous.guard?.[0] === guard?.[0] &&
      previous.guard?.[1] === guard?.[1] &&
      previous.guard?.[2] === guard?.[2]
    )
      return previous.span;
    const span = locateTextRange(text, anchor);
    this.entries.set(anchor, {
      quote,
      prefix,
      suffix,
      guard: guard && [...guard],
      span,
    });
    return span;
  }
}

/** Find each end independently. Its surrounding text still exists when words
 * are inserted between the two ends. Keep ties so we can decline ambiguous
 * matches instead of attaching ink to a different copy of the phrase. */
function strongestEdges(
  text: string,
  glyph: string,
  score: (pos: number) => number,
) {
  const positions: number[] = [];
  let best = -1;
  for (const pos of occurrences(text, glyph)) {
    const strength = score(pos);
    if (strength < best) continue;
    if (strength > best) positions.length = 0;
    positions.push(pos);
    best = strength;
  }
  return {positions, strength: best};
}

export function locateTextRange(
  text: string,
  anchor: Quote,
): TextSpan | undefined {
  const {quote, prefix, suffix} = anchor;
  if (!distinguished(anchor, prefix.length, suffix.length)) return;
  const exact = locateText(text, anchor);
  const original: TextSpan | undefined =
    exact === undefined ? undefined : [exact, exact + quote.length];
  const leftScore = (start: number) =>
    prefix ? matchingLeft(text, start, prefix) : Number(start === 0);
  const rightScore = (end: number) =>
    suffix ? matchingRight(text, end, suffix) : Number(end === text.length);
  const exactScore = original
    ? leftScore(original[0]) + rightScore(original[1])
    : -1;
  if (exactScore === (prefix.length || 1) + (suffix.length || 1))
    return original;

  const glyphs = Array.from(quote);
  if (glyphs.length < 2) return original;
  const last = glyphs[glyphs.length - 1];
  const starts = strongestEdges(text, glyphs[0], leftScore);
  const ends = strongestEdges(text, last, pos => rightScore(pos + last.length));
  const strength = starts.strength + ends.strength;
  if (
    !starts.positions.length ||
    !ends.positions.length ||
    strength <= Math.max(0, exactScore)
  )
    return original;
  if (anchor.guard) {
    const left = prefix ? starts.strength : 0;
    const right = suffix ? ends.strength : 0;
    if (!distinguished(anchor, left, right)) return original;
    if (
      left + right < prefix.length + suffix.length &&
      text.includes(prefix + suffix)
    )
      return original;
  }

  // A wider interval contains every ordered match in a narrower interval.
  // Checking the widest pair and its two nearest alternatives establishes
  // uniqueness without testing every combination of repeated characters.
  const containsQuote = (start: number, end: number) => {
    if (end - start < quote.length) return false;
    let next = 1;
    for (const char of text.slice(
      start + glyphs[0].length,
      end - last.length,
    )) {
      if (next === glyphs.length - 1) break;
      if (char === glyphs[next]) next++;
    }
    return next === glyphs.length - 1;
  };
  const start = starts.positions[0];
  const endIndex = ends.positions.length - 1;
  const end = ends.positions[endIndex] + last.length;
  if (end - start <= quote.length || !containsQuote(start, end))
    return original;
  if (starts.positions.length > 1 && containsQuote(starts.positions[1], end))
    return original;
  if (
    endIndex > 0 &&
    containsQuote(start, ends.positions[endIndex - 1] + last.length)
  )
    return original;
  return [start, end];
}

const skipText =
  'script,style,button,svg,mjx-container,.math-block,.internal-embed,' +
  '.frontmatter,.metadata-container,.collapse-indicator,' +
  '.heading-collapse-indicator,.list-collapse-indicator,[aria-hidden="true"],' +
  '[hidden],.cm-formatting,.cm-hmd-list-indent,.cm-indent,.cm-widgetBuffer,' +
  '.cm-fold-indicator,.cm-lineNumbers';

/** A single layout pass can resolve all the marks in one card. Range rectangles
 * are measured in the owning document and converted to card-content units. */
export class CardTextLayout {
  private readonly runs: Run[] = [];
  readonly text: string;
  private readonly range: Range;

  constructor(
    root: HTMLElement,
    private readonly toLocal: ToLocal,
    private readonly lookup = new TextLookup(),
  ) {
    const doc = root.ownerDocument;
    this.range = doc.createRange();
    const walk = doc.createTreeWalker(root, 1 | 4, {
      acceptNode: n =>
        n.nodeType === 3 ? 1 : (n as Element).matches(skipText) ? 2 : 3,
    });
    const chunks: string[] = [];
    let offset = 0;
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const node = n as Text;
      const value = node.data;
      // Runs without spaces already have the desired UTF-16 offsets.
      const clean = value.replace(/[\s\u200B]/gu, '');
      const length = clean.length;
      if (!length) continue;
      let offsets: number[] | undefined;
      if (length !== value.length) {
        offsets = [];
        for (let i = 0; i < value.length; i++)
          if (value[i] === clean[offsets.length]) offsets.push(i);
      }
      this.runs.push({node, start: offset, length, offsets});
      offset += length;
      chunks.push(clean);
    }
    this.text = chunks.join('');
  }

  /** Resolve visible cell spans lazily, only on cards with table comments. */
  tableCells(): CellRange[] {
    const cells: CellRange[] = [];
    let current: CellRange | undefined;
    for (const run of this.runs) {
      const cell =
        run.node.parentElement?.closest<HTMLTableCellElement>('td,th');
      if (!cell) continue;
      if (current?.cell !== cell) {
        current = {cell, start: run.start, end: run.start};
        cells.push(current);
      }
      current.end = run.start + run.length;
    }
    return cells;
  }

  private box(r: DOMRect): Box | undefined {
    if (!(r.width > 0 && r.height > 0)) return;
    const a = this.toLocal(r.left, r.top);
    const b = this.toLocal(r.right, r.bottom);
    if (a && b && b[0] > a[0] && b[1] > a[1])
      return [a[0], a[1], b[0] - a[0], b[1] - a[1]];
    return undefined;
  }

  private setRange(run: Run, from: number, to: number) {
    this.range.setStart(run.node, run.offsets?.[from] ?? from);
    this.range.setEnd(run.node, (run.offsets?.[to - 1] ?? to - 1) + 1);
  }

  /** Discard whole runs and groups of glyphs outside the stroke before
   * measuring individual characters in the same paragraph. */
  private markedOffsets(
    intersects: (box: Box) => boolean,
    marked: (box: Box) => boolean,
  ) {
    const found: number[] = [];
    const visit = (run: Run, from: number, to: number) => {
      this.setRange(run, from, to);
      const rect = this.box(this.range.getBoundingClientRect());
      if (!rect || !intersects(rect)) return;
      if (to - from === 1) {
        if (marked(rect)) found.push(run.start + from);
        return;
      }
      const mid = Math.floor((from + to) / 2);
      visit(run, from, mid);
      visit(run, mid, to);
    };
    for (const run of this.runs) visit(run, 0, run.length);
    return found;
  }

  lines(start: number, end: number): Box[] {
    const boxes: Box[] = [];
    // Runs partition the normalized text. Seek the first overlapping run
    // once per stroke rather than revisiting every preceding paragraph.
    let low = 0;
    let high = this.runs.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const run = this.runs[mid];
      if (run.start + run.length <= start) low = mid + 1;
      else high = mid;
    }
    for (let i = low; i < this.runs.length; i++) {
      const run = this.runs[i];
      if (run.start >= end) break;
      const from = Math.max(0, start - run.start);
      const to = Math.min(run.length, end - run.start);
      if (from >= to) continue;
      this.setRange(run, from, to);
      for (const r of Array.from(this.range.getClientRects())) {
        const box = this.box(r);
        if (box) boxes.push(box);
      }
    }
    const lines: Box[] = [];
    boxes.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    for (const box of boxes) {
      const last = lines[lines.length - 1];
      if (
        !last ||
        Math.min(last[1] + last[3], box[1] + box[3]) - box[1] <
          0.5 * Math.min(box[3], last[3])
      )
        lines.push(box);
      else lines[lines.length - 1] = union(last, box);
    }
    return lines;
  }

  capture(points: Point[]): TextAnchor | undefined {
    const bounds = loopBox(points);
    if (!bounds) return this.captureUnderline(points);
    const found = this.markedOffsets(
      rect => overlaps(rect, bounds),
      ([x, y, w, h]) => inside(x + w / 2, y + h / 2, points),
    );
    return this.anchorFor(found);
  }

  /** The endpoint may sit in the margin beside a word. Require one
   * contiguous span on the same row, not just the nearest paragraph. */
  captureEndpoint([x, y]: Point): TextAnchor | undefined {
    const near = ([left, top, width, height]: Box) =>
      y >= top && y <= top + height && x >= left - 16 && x <= left + width + 16;
    const anchor = this.anchorFor(this.markedOffsets(near, near));
    if (anchor?.rows === 1) return anchor;
    return;
  }

  captureUnderline(points: Point[]): TextAnchor | undefined {
    const bounds = underlineBox(points);
    if (!bounds) return;
    const [left, top, width, height] = bounds;
    const right = left + width;
    const bottom = top + height;
    const found = this.markedOffsets(
      ([x, y, w, h]) =>
        x <= right && x + w >= left && y <= bottom && y + 1.35 * h >= top,
      ([x, y, w, h]) => {
        const center = x + w / 2;
        const baselineEdge = y + h;
        return (
          center >= left &&
          center <= right &&
          top >= baselineEdge - 0.32 * h &&
          bottom <= baselineEdge + 0.35 * h
        );
      },
    );
    const anchor = this.anchorFor(found);
    if (!anchor || anchor.rows !== 1) return;
    const [x, , w, h] = anchor.box;
    // A divider passing underneath just a few letters is still a drawing.
    if (
      left < x - 0.65 * h ||
      right > x + w + 0.65 * h ||
      width < 0.35 * Math.min(w, h) ||
      height > 0.5 * h
    )
      return;
    return anchor;
  }

  private anchorFor(found: number[]): TextAnchor | undefined {
    if (!found.length) return;
    const start = found[0];
    const end = found[found.length - 1] + 1;
    // A free sketch covering disjoint words on adjacent lines has no unique
    // text range. Leave it in card coordinates.
    if (end - start !== found.length) return;
    const lines = this.lines(start, end);
    if (!lines.length) return;
    const selector = describeQuote(this.text, start, end);
    if (selector.guard && locateText(this.text, selector) !== start) return;
    return {...selector, box: lines.reduce(union), rows: lines.length};
  }

  project(anchor: TextAnchor, points: Point[]): Point[][] | undefined {
    const span = this.lookup.locate(this.text, anchor);
    if (!span) return;
    const lines = this.lines(...span);
    if (!lines.length) return;
    const targets =
      lines.length === anchor.rows ? [lines.reduce(union)] : lines;
    return targets.map(target =>
      points.map(([x, y]) => [
        fit(x, anchor.box[0], anchor.box[2], target[0], target[2]),
        fit(y, anchor.box[1], anchor.box[3], target[1], target[3]),
      ]),
    );
  }
}

/** Keep the pen's original margin outside each line fragment, including
 * when only the last character wraps onto a new line. */
function fit(
  value: number,
  old: number,
  length: number,
  next: number,
  size: number,
) {
  const delta = value - old;
  if (delta < 0) return next + delta;
  if (delta > length) return next + size + (delta - length);
  return next + (delta / length) * size;
}
