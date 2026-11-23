/**
 * OverlayRenderer: draws card titles in a layer of our own on top of the
 * canvas, only for cards whose content Obsidian has unloaded.
 *
 * The overlay sits inside the canvas's transformed layer, so labels are
 * placed with canvas coordinates; only sizes need the scale. Each label
 * follows its node's current position, so it stays on the card while the
 * card is dragged.
 */
import type {Card} from './card';
import {LINE_HEIGHT, PADDING, titleLayout} from './lod';
import {NodeMatcher} from './match';
import {OVERLAY_CLASS} from './viewport';
import type {ViewportState} from './viewport';

export class OverlayRenderer {
  private readonly el: HTMLElement;
  private readonly labels = new Map<string, HTMLElement>();
  private readonly matcher = new NodeMatcher<HTMLElement>();
  private cards: Card[] = [];

  constructor() {
    this.el = document.createElement('div');
    this.el.className = OVERLAY_CLASS;
  }

  setCards(cards: Card[]) {
    this.cards = cards;
    for (const label of this.labels.values()) label.remove();
    this.labels.clear();
  }

  render(layer: HTMLElement, state: ViewportState) {
    if (this.el.parentElement !== layer) layer.appendChild(this.el);
    // Match every node, loaded or not, so a node is already known by the
    // time it is dragged.
    const where = this.matcher.match(state.nodes, this.cards);
    for (const card of this.cards) {
      const node = where.get(card.id);
      const rect = node?.unloaded ? node.rect : undefined;
      const layout = rect
        ? titleLayout(rect.width, rect.height, state.scale, card.title)
        : null;
      if (!rect || layout === null) {
        this.labels.get(card.id)?.remove();
        this.labels.delete(card.id);
        continue;
      }
      const label = this.labelFor(card);
      setStyle(label, 'transform', `translate(${rect.x}px, ${rect.y}px)`);
      setStyle(label, 'width', `${rect.width}px`);
      setStyle(label, 'height', `${rect.height}px`);
      // Sizes in canvas units: screen px divided by the scale.
      const font = layout.fontPx / state.scale;
      setStyle(label, 'font-size', `${font}px`);
      setStyle(label, 'padding', `0 ${font * PADDING}px`);
      const text = label.firstElementChild as HTMLElement;
      setStyle(text, '-webkit-line-clamp', String(layout.lines));
      // Fallback if line-clamp is ignored: cut at a whole line.
      setStyle(text, 'max-height', `${layout.lines * LINE_HEIGHT}em`);
    }
  }

  destroy() {
    this.el.remove();
    this.labels.clear();
  }

  private labelFor(card: Card): HTMLElement {
    let label = this.labels.get(card.id);
    if (label) return label;
    label = document.createElement('div');
    label.className = 'canvas-lod-label';
    const text = document.createElement('span');
    text.textContent = card.title;
    label.appendChild(text);
    this.el.appendChild(label);
    this.labels.set(card.id, label);
    return label;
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
