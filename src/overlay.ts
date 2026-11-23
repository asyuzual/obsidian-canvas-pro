/**
 * OverlayRenderer: draws cards and group titles in a layer of our own on
 * top of the canvas whenever Obsidian's own card text would be too small
 * to read.
 *
 * - A card is drawn by us when Obsidian has unloaded its content (zoomed
 *   far out), or has it loaded but the zoom is below `readScale`. In the
 *   second case Obsidian's tiny text is hidden under ours. Cards being
 *   edited are always left to Obsidian.
 * - Each drawn card shows its title, top-left like a note card, and its
 *   summary below when there is room (LodPolicy decides the sizes).
 * - Each labelled group gets a big title just above it, so the structure
 *   of the canvas reads at a glance, like Heptabase's sections.
 * - When most titles in a group would be cut to almost nothing, the whole
 *   group's card titles are left out and its group title speaks for them.
 *
 * The overlay sits inside the canvas's transformed layer, so labels are
 * placed with canvas coordinates; only sizes need the scale. Labels follow
 * their node's current position, so they stay put while a card is dragged.
 */
import {groupOfCards} from './card';
import type {Card, Group, Rect} from './card';
import {
  LINE_HEIGHT,
  PAD_X,
  SUMMARY_GAP,
  SUMMARY_LINE_HEIGHT,
  cardLayout,
  groupTitleFontPx,
} from './lod';
import type {CardLayout} from './lod';
import {NodeMatcher} from './match';
import {OVERLAY_CLASS} from './viewport';
import type {NodeState, ViewportState} from './viewport';

/** A card title is crowded when less than this share of it shows. */
export const CROWDED = 0.6;

/** Set on the overlay while it is drawing; styles.css then hides
 * Obsidian's own group labels and placeholder icons. */
const ACTIVE_CLASS = 'is-active';

/** Set on a node whose loaded content we draw over; styles.css hides
 * Obsidian's content there. Not a class, so Obsidian's own class changes
 * never clear it, and our MutationObserver (which watches style and class)
 * does not react to it. */
export const COVER_ATTR = 'data-canvas-lod-cover';

export class OverlayRenderer {
  private readonly el: HTMLElement;
  private readonly cardLabels = new Map<string, HTMLElement>();
  private readonly groupLabels = new Map<string, HTMLElement>();
  private readonly matcher = new NodeMatcher<HTMLElement>();
  private readonly covered = new Set<HTMLElement>();
  private cards: Card[] = [];
  private groups: Group[] = [];
  private groupOf = new Map<string, string>();

  constructor() {
    this.el = document.createElement('div');
    this.el.className = OVERLAY_CLASS;
  }

  setData(cards: Card[], groups: Group[]) {
    this.cards = cards;
    this.groups = groups;
    this.groupOf = groupOfCards(cards, groups);
    for (const label of this.cardLabels.values()) label.remove();
    for (const label of this.groupLabels.values()) label.remove();
    this.cardLabels.clear();
    this.groupLabels.clear();
  }

  render(layer: HTMLElement, state: ViewportState, readScale: number) {
    if (this.el.parentElement !== layer) layer.appendChild(this.el);
    // Match every node, loaded or not, so a node is already known by the
    // time it is dragged.
    const where = this.matcher.match(state.nodes, [
      ...this.cards,
      ...this.groups,
    ]);
    const tooSmall = state.scale < readScale;
    const drawn = (n: NodeState) =>
      !n.group && !n.editing && (n.unloaded || tooSmall);

    // Lay out every card first, so each group can decide as a whole.
    const layouts = new Map<string, {node: NodeState; layout: CardLayout}>();
    for (const card of this.cards) {
      const node = where.get(card.id);
      if (!node || !drawn(node)) continue;
      const layout = cardLayout(
        node.rect.width,
        node.rect.height,
        state.scale,
        card.title,
        card.summary,
        readScale,
      );
      if (layout) layouts.set(card.id, {node, layout});
    }
    const active = layouts.size > 0;
    this.el.classList.toggle(ACTIVE_CLASS, active);

    const shownGroups = this.renderGroups(where, state, readScale, active);

    const crowd = new Map<string, {crowded: number; total: number}>();
    for (const [id, {layout}] of layouts) {
      const g = this.groupOf.get(id);
      if (g === undefined) continue;
      const c = crowd.get(g) ?? {crowded: 0, total: 0};
      c.total++;
      if (layout.title.fits < CROWDED) c.crowded++;
      crowd.set(g, c);
    }
    const quiet = (id: string) => {
      const g = this.groupOf.get(id);
      const c = g === undefined ? undefined : crowd.get(g);
      return !!c && shownGroups.has(g!) && c.crowded * 2 >= c.total;
    };

    const nowCovered = new Set<HTMLElement>();
    for (const card of this.cards) {
      const placed = layouts.get(card.id);
      if (!placed) {
        this.drop(this.cardLabels, card.id);
        continue;
      }
      const {node} = placed;
      // Loaded content we draw over gets hidden, even when this card's
      // title is left out for its group's: tiny text would only be noise.
      if (!node.unloaded) nowCovered.add(node.el);
      if (quiet(card.id)) {
        this.drop(this.cardLabels, card.id);
        continue;
      }
      this.drawCard(card, node.rect, placed.layout, state.scale);
    }
    this.cover(nowCovered);
  }

  destroy() {
    this.cover(new Set());
    this.el.remove();
    this.cardLabels.clear();
    this.groupLabels.clear();
  }

  private renderGroups(
    where: Map<string, NodeState>,
    state: ViewportState,
    readScale: number,
    active: boolean,
  ): Set<string> {
    const shown = new Set<string>();
    for (const group of this.groups) {
      const node = where.get(group.id);
      const font =
        active && node
          ? groupTitleFontPx(
              node.rect.width,
              state.scale,
              roomAbove(node, state.nodes) * state.scale,
              readScale,
            )
          : null;
      if (!node || font === null) {
        this.drop(this.groupLabels, group.id);
        continue;
      }
      shown.add(group.id);
      const label = this.labelFor(this.groupLabels, group.id, [
        'canvas-lod-group',
      ]);
      setText(label, 0, group.label);
      const {x, y, width} = node.rect;
      // Sits on the group's top edge, growing upwards.
      setStyle(
        label,
        'transform',
        `translate(${x}px, ${y}px) translateY(-100%)`,
      );
      setStyle(label, 'width', `${width}px`);
      setStyle(label, 'font-size', `${font / state.scale}px`);
    }
    return shown;
  }

  private drawCard(card: Card, rect: Rect, layout: CardLayout, scale: number) {
    const label = this.labelFor(this.cardLabels, card.id, ['canvas-lod-card']);
    // Sizes in canvas units: screen px divided by the scale.
    const t = layout.title;
    const font = t.fontPx / scale;
    setStyle(label, 'transform', `translate(${rect.x}px, ${rect.y}px)`);
    setStyle(label, 'width', `${rect.width}px`);
    setStyle(label, 'height', `${rect.height}px`);
    setStyle(label, 'font-size', `${font}px`);
    setStyle(label, 'padding', `${t.padY / scale}px ${font * PAD_X}px`);

    const title = setText(label, 0, card.title);
    setStyle(title, '-webkit-line-clamp', String(t.lines));
    // Fallback if line-clamp is ignored: cut at a whole line.
    setStyle(title, 'max-height', `${t.lines * LINE_HEIGHT}em`);

    const s = layout.summary;
    if (s && card.summary) {
      const summary = setText(label, 1, card.summary);
      summary.classList.add('canvas-lod-summary');
      setStyle(summary, 'font-size', `${s.fontPx / scale}px`);
      setStyle(summary, 'margin-top', `${SUMMARY_GAP}em`);
      setStyle(summary, '-webkit-line-clamp', String(s.lines));
      setStyle(summary, 'max-height', `${s.lines * SUMMARY_LINE_HEIGHT}em`);
    } else {
      label.children[1]?.remove();
    }
  }

  /** Marks exactly `nodes` as covered, unmarking the rest. */
  private cover(nodes: Set<HTMLElement>) {
    for (const el of this.covered) {
      if (!nodes.has(el)) el.removeAttribute(COVER_ATTR);
    }
    for (const el of nodes) {
      if (!this.covered.has(el)) el.setAttribute(COVER_ATTR, '');
    }
    this.covered.clear();
    for (const el of nodes) this.covered.add(el);
  }

  private labelFor(
    labels: Map<string, HTMLElement>,
    id: string,
    classes: string[],
  ): HTMLElement {
    let label = labels.get(id);
    if (label) return label;
    label = document.createElement('div');
    label.classList.add('canvas-lod-label', ...classes);
    this.el.appendChild(label);
    labels.set(id, label);
    return label;
  }

  private drop(labels: Map<string, HTMLElement>, id: string) {
    labels.get(id)?.remove();
    labels.delete(id);
  }
}

/**
 * Free space above a node, in canvas units: the distance from its top edge
 * up to the nearest node that overlaps it horizontally. Infinity if none.
 */
export function roomAbove(node: NodeState, nodes: NodeState[]): number {
  const {x, y, width} = node.rect;
  let floor = -Infinity;
  for (const other of nodes) {
    if (other === node) continue;
    const r = other.rect;
    const bottom = r.y + r.height;
    const overlaps = r.x < x + width && r.x + r.width > x;
    if (overlaps && bottom <= y + 1) floor = Math.max(floor, bottom);
  }
  return y - floor;
}

/** The `index`-th child span of `parent`, created if missing, holding
 * `text`. */
function setText(parent: HTMLElement, index: number, text: string) {
  let span = parent.children[index] as HTMLElement | undefined;
  if (!span) {
    span = document.createElement('span');
    parent.appendChild(span);
  }
  if (span.textContent !== text) span.textContent = text;
  return span;
}

/**
 * Writes a CSS property only when it changes, to keep DOM churn low.
 * Uses setProperty so vendor-prefixed properties work too.
 */
function setStyle(el: HTMLElement, name: string, value: string) {
  if (el.style.getPropertyValue(name) !== value) {
    el.style.setProperty(name, value);
  }
}
