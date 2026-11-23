/**
 * OverlayRenderer: draws titles in a layer of our own on top of the canvas
 * while Obsidian has unloaded card content (zoomed out).
 *
 * - Each card whose content is unloaded gets its title, top-left like a
 *   note card, at the size LodPolicy gives.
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
import {LINE_HEIGHT, PAD_X, cardTitleLayout, groupTitleFontPx} from './lod';
import type {TitleLayout} from './lod';
import {NodeMatcher} from './match';
import {OVERLAY_CLASS} from './viewport';
import type {NodeState, ViewportState} from './viewport';

/** A card title is crowded when less than this share of it shows. */
export const CROWDED = 0.6;

/** Set on the overlay while it is drawing; styles.css then hides
 * Obsidian's own group labels and placeholder icons. */
const ACTIVE_CLASS = 'is-active';

export class OverlayRenderer {
  private readonly el: HTMLElement;
  private readonly cardLabels = new Map<string, HTMLElement>();
  private readonly groupLabels = new Map<string, HTMLElement>();
  private readonly matcher = new NodeMatcher<HTMLElement>();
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

  render(layer: HTMLElement, state: ViewportState) {
    if (this.el.parentElement !== layer) layer.appendChild(this.el);
    // Match every node, loaded or not, so a node is already known by the
    // time it is dragged.
    const where = this.matcher.match(state.nodes, [
      ...this.cards,
      ...this.groups,
    ]);
    const active = state.nodes.some(n => n.unloaded);
    this.el.classList.toggle(ACTIVE_CLASS, active);

    const shownGroups = new Set<string>();
    for (const group of this.groups) {
      const node = where.get(group.id);
      const font =
        active && node
          ? groupTitleFontPx(
              node.rect.width,
              state.scale,
              roomAbove(node, state.nodes) * state.scale,
            )
          : null;
      if (!node || font === null) {
        this.drop(this.groupLabels, group.id);
        continue;
      }
      shownGroups.add(group.id);
      const label = this.labelFor(this.groupLabels, group.id, group.label, [
        'canvas-lod-group',
      ]);
      const {x, y, width} = node.rect;
      const size = font / state.scale; // canvas units
      // Sits on the group's top edge, growing upwards.
      setStyle(
        label,
        'transform',
        `translate(${x}px, ${y}px) translateY(-100%)`,
      );
      setStyle(label, 'width', `${width}px`);
      setStyle(label, 'font-size', `${size}px`);
    }

    // Lay out every card first, so each group can decide as a whole.
    const layouts = new Map<string, {rect: Rect; layout: TitleLayout}>();
    const crowd = new Map<string, {crowded: number; total: number}>();
    for (const card of this.cards) {
      const node = where.get(card.id);
      if (!node?.unloaded) continue;
      const layout = cardTitleLayout(
        node.rect.width,
        node.rect.height,
        state.scale,
        card.title,
      );
      if (!layout) continue;
      layouts.set(card.id, {rect: node.rect, layout});
      const g = this.groupOf.get(card.id);
      if (g === undefined) continue;
      const c = crowd.get(g) ?? {crowded: 0, total: 0};
      c.total++;
      if (layout.fits < CROWDED) c.crowded++;
      crowd.set(g, c);
    }
    const quiet = (id: string) => {
      const g = this.groupOf.get(id);
      const c = g === undefined ? undefined : crowd.get(g);
      return !!c && shownGroups.has(g!) && c.crowded * 2 >= c.total;
    };

    for (const card of this.cards) {
      const placed = layouts.get(card.id);
      if (!placed || quiet(card.id)) {
        this.drop(this.cardLabels, card.id);
        continue;
      }
      const {rect, layout} = placed;
      const label = this.labelFor(this.cardLabels, card.id, card.title, [
        'canvas-lod-card',
      ]);
      // Sizes in canvas units: screen px divided by the scale.
      const font = layout.fontPx / state.scale;
      const padY = layout.padY / state.scale;
      setStyle(label, 'transform', `translate(${rect.x}px, ${rect.y}px)`);
      setStyle(label, 'width', `${rect.width}px`);
      setStyle(label, 'height', `${rect.height}px`);
      setStyle(label, 'font-size', `${font}px`);
      setStyle(label, 'padding', `${padY}px ${font * PAD_X}px`);
      const text = label.firstElementChild as HTMLElement;
      setStyle(text, '-webkit-line-clamp', String(layout.lines));
      // Fallback if line-clamp is ignored: cut at a whole line.
      setStyle(text, 'max-height', `${layout.lines * LINE_HEIGHT}em`);
    }
  }

  destroy() {
    this.el.remove();
    this.cardLabels.clear();
    this.groupLabels.clear();
  }

  private labelFor(
    labels: Map<string, HTMLElement>,
    id: string,
    words: string,
    classes: string[],
  ): HTMLElement {
    let label = labels.get(id);
    if (label) return label;
    label = document.createElement('div');
    label.classList.add('canvas-lod-label', ...classes);
    const text = document.createElement('span');
    text.textContent = words;
    label.appendChild(text);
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
 * Writes a CSS property only when it changes, to keep DOM churn low.
 * Uses setProperty so vendor-prefixed properties work too.
 */
function setStyle(el: HTMLElement, name: string, value: string) {
  if (el.style.getPropertyValue(name) !== value) {
    el.style.setProperty(name, value);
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
