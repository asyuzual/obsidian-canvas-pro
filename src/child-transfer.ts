import type {CanvasData} from 'obsidian/canvas';
import {identity} from './card-link-data';
import {validNode} from './nested-extract';
import {parseCanvas} from './nested-data';

/** Keep both graphs detached from Canvas. Reject collisions instead of
 * rewriting native IDs that may already be referenced by ink or links. */
export function appendCards(raw: string, incoming: CanvasData) {
  const child = parseCanvas(raw);
  child.nodes ??= [];
  child.edges ??= [];
  const used = new Set<string>();
  const links = new Set<string>();
  const reserve = (id: string) => {
    if (typeof id !== 'string' || !id.trim() || used.has(id))
      throw Error('Duplicate ID');
    used.add(id);
  };
  const residents = new Set<string>();
  function check(graph: CanvasData) {
    const ids = new Set<string>();
    for (const node of graph.nodes) {
      if (!validNode(node)) throw Error('Malformed card');
      reserve(node.id);
      ids.add(node.id);
      const id = identity(node);
      if (id && links.has(id)) throw Error('Duplicate card link');
      if (id) links.add(id);
    }
    for (const edge of graph.edges) {
      reserve(edge.id);
      // A second drop can reconnect an incoming card to an earlier one.
      // Reject orphan edges and edges unrelated to this transfer.
      const from = ids.has(edge.fromNode);
      const to = ids.has(edge.toNode);
      if (
        (!from && !to) ||
        (!from && !residents.has(edge.fromNode)) ||
        (!to && !residents.has(edge.toNode))
      )
        throw Error('Dangling edge');
    }
  }
  check(child);
  for (const card of child.nodes) residents.add(card.id);
  check(incoming);
  if (!incoming.nodes.length) throw Error('Empty selection');
  let left = Infinity;
  let top = Infinity;
  for (const card of incoming.nodes) {
    left = Math.min(left, card.x);
    top = Math.min(top, card.y);
  }
  let right = -Infinity;
  let start = Infinity;
  for (const card of child.nodes) {
    right = Math.max(right, card.x + card.width);
    start = Math.min(start, card.y);
  }
  const dx = child.nodes.length ? right + 80 - left : 0;
  const dy = child.nodes.length ? start - top : 0;
  for (const card of incoming.nodes) {
    const moved = {...card, x: card.x + dx, y: card.y + dy};
    if (!validNode(moved) || moved.x <= right) throw Error('Invalid placement');
    child.nodes.push(moved);
  }
  for (const edge of incoming.edges) child.edges.push(edge);
  return JSON.stringify(child, null, '\t');
}
