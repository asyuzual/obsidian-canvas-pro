/**
 * Matches the canvas's node elements to cards and groups.
 *
 * Node elements carry no id, so the first match is by rectangle: a node
 * sits exactly where the .canvas file says it is. After that the element is
 * remembered, so a card keeps its match while it is being dragged and its
 * position no longer agrees with the file.
 */
import type {Rect} from './card';
import {rectKey} from './viewport';

/** Anything in the .canvas file with an id and a rectangle. */
export interface Placed {
  id: string;
  rect: Rect;
}

/** A node element on the canvas and where it is right now. */
export interface NodeOnCanvas<E extends object> {
  el: E;
  rect: Rect;
}

export class NodeMatcher<E extends object> {
  private readonly known = new WeakMap<E, string>();

  /**
   * Returns each matched item's id with its node, which carries the node's
   * current rectangle. Nodes that match no item (images, links) are
   * skipped.
   */
  match<N extends NodeOnCanvas<E>>(
    nodes: N[],
    items: Placed[],
  ): Map<string, N> {
    const ids = new Set(items.map(c => c.id));
    const byRect = new Map(items.map(c => [rectKey(c.rect), c.id]));
    const out = new Map<string, N>();
    for (const node of nodes) {
      let id = this.known.get(node.el);
      if (id === undefined || !ids.has(id)) {
        id = byRect.get(rectKey(node.rect));
        if (id === undefined) continue;
        this.known.set(node.el, id);
      }
      out.set(id, node);
    }
    return out;
  }
}
