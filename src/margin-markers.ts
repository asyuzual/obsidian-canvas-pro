import {CardInkText} from './card-ink-text';
import {label} from './language';
import {attempt} from './lifecycle';
import {indexCells, locateMargin, needsCellIndex} from './margin-anchor';
import {getMarginNotes, type MarginNote} from './margin-notes';
import type {Source, TextBoard} from './text-selection';
import {iconButton} from './tool-button';

const NS = 'http://www.w3.org/2000/svg';
const TARGET = '.canvas-lod-margin-target';

type PickNote = (source: Source, ids: string[]) => void;

/** Position hit areas with the same text ranges and scroll transform as
 * card ink. Never split the preview's text nodes or edit the Markdown. */
function mount(
  source: Source,
  pick: PickNote,
  current: () => MarginNote | undefined,
) {
  const node = source.nodeEl;
  const doc = node.ownerDocument;
  const svg = doc.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'canvas-lod-margin-marks');
  const group = svg.appendChild(doc.createElementNS(NS, 'g'));
  const targets = new Map<string, SVGGElement>();
  let fallback: HTMLButtonElement | undefined;
  let missing: string[] = [];

  function activate(e: MouseEvent | KeyboardEvent) {
    const el = (e.target as Element).closest<SVGGElement>(TARGET);
    const id = el?.dataset.marginId;
    if (!id || !el || source.isEditing) return;
    e.stopPropagation();
    e.preventDefault();
    if ('key' in e) return pick(source, [id]);
    const ids = new Set([id]);
    if (e.detail) {
      for (const hit of doc.elementsFromPoint(e.clientX, e.clientY)) {
        if (!svg.contains(hit)) continue;
        const other = hit.closest<SVGGElement>(TARGET)?.dataset.marginId;
        if (other) ids.add(other);
      }
    }
    pick(source, [...ids]);
  }
  for (const type of ['pointerdown', 'mousedown', 'dblclick'])
    svg.addEventListener(type, e => {
      e.stopPropagation();
      e.preventDefault();
    });
  svg.addEventListener('click', activate);
  svg.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') activate(e);
  });

  function refresh() {
    if (source.isEditing || !node.isConnected) return;
    const container = node.querySelector(':scope > .canvas-node-container');
    if (container && svg.parentElement !== container)
      container.appendChild(svg);
    const layout =
      container && attempt('margin layout', () => tracker?.layout());
    const selected = current();
    const notes = getMarginNotes(source);
    if (selected && !notes.some(n => n.id === selected.id))
      notes.push(selected);
    const fragment = doc.adoptNode(createFragment());
    targets.clear();
    missing = [];
    const cells =
      layout && notes.some(needsCellIndex)
        ? indexCells(layout.tableCells())
        : undefined;
    for (const note of notes) {
      const span = layout && locateMargin(layout.text, note, cells);
      const lines = span && layout?.lines(...span);
      if (!lines?.length) {
        missing.push(note.id);
        continue;
      }
      const target = doc.createElementNS(NS, 'g');
      target.setAttribute('class', TARGET.slice(1));
      target.setAttribute('role', 'button');
      target.setAttribute(
        'aria-label',
        label('评论 · ', 'Comment · ') + note.quote,
      );
      target.setAttribute('aria-expanded', String(selected?.id === note.id));
      target.tabIndex = 0;
      target.dataset.marginId = note.id;
      for (const [row, [x, y, width, height]] of lines.entries()) {
        const rect = target.appendChild(doc.createElementNS(NS, 'rect'));
        rect.dataset.row = String(row);
        rect.setAttribute('x', String(x));
        rect.setAttribute('y', String(y));
        rect.setAttribute('width', String(width));
        rect.setAttribute('height', String(height));
        rect.setAttribute('rx', '2');
        const line = target.appendChild(doc.createElementNS(NS, 'path'));
        line.setAttribute('d', 'M' + x + ' ' + (y + height + 1) + 'h' + width);
      }
      fragment.appendChild(target);
      targets.set(note.id, target);
    }
    group.replaceChildren(fragment);
    if (missing.length && !fallback) {
      fallback = iconButton(
        node,
        'message-square-text',
        label('查看未定位的评论', 'View unmatched comments'),
        () => pick(source, missing),
      );
      fallback.classList.add('canvas-lod-margin-marker');
    } else if (!missing.length && fallback) {
      fallback.remove();
      fallback = undefined;
    }
  }
  const tracker = attempt(
    'margin text',
    () =>
      new CardInkText(
        node,
        group,
        () => attempt('margin marks', refresh),
        () => {},
        true,
      ),
  );
  return {
    location(id: string) {
      return targets.get(id)?.querySelector('rect');
    },
    refresh,
    destroy() {
      tracker?.destroy();
      svg.remove();
      fallback?.remove();
    },
  };
}

/** Keep geometry observers only on mounted cards with comments. Canvas
 * reuses detached nodes as they leave and re-enter the viewport. */
export function installMarginMarkers(board: TextBoard, pick: PickNote) {
  const layer = board.canvasEl;
  const sources = new WeakMap<HTMLElement, Source>();
  const mounted = new Map<HTMLElement, ReturnType<typeof mount>>();
  let selected: {source: Source; note: MarginNote} | undefined;

  function sync(node: HTMLElement) {
    const source = sources.get(node);
    let marks = mounted.get(node);
    if (
      !source ||
      node.parentElement !== layer ||
      board.nodes.get(source.id) !== source
    ) {
      marks?.destroy();
      mounted.delete(node);
      return;
    }
    if (!marks) {
      marks = mount(source, pick, () =>
        selected?.source === source ? selected.note : undefined,
      );
      mounted.set(node, marks);
    }
    attempt('margin marks', marks.refresh);
  }
  const observer = new layer.ownerDocument.defaultView!.MutationObserver(
    records => {
      for (const record of records) {
        for (const n of Array.from(record.removedNodes))
          if (mounted.has(n as HTMLElement)) sync(n as HTMLElement);
        for (const n of Array.from(record.addedNodes))
          if (sources.has(n as HTMLElement)) sync(n as HTMLElement);
      }
    },
  );
  observer.observe(layer, {childList: true});

  function mark(id: string, stored: unknown) {
    const source = board.nodes.get(id);
    if (!source?.nodeEl) return;
    const node = source.nodeEl;
    const show =
      (Array.isArray(stored) && stored.length) || selected?.source === source;
    const old = sources.get(node);
    if (!show && !old) return;
    if (old && old !== source) {
      mounted.get(node)?.destroy();
      mounted.delete(node);
    }
    if (show) sources.set(node, source);
    else sources.delete(node);
    sync(node);
  }
  return {
    mark,
    select(value?: typeof selected) {
      selected = value;
      if (value) mark(value.source.id, [value.note]);
    },
    location(source: Source, id: string) {
      return mounted.get(source.nodeEl)?.location(id);
    },
    destroy() {
      observer.disconnect();
      for (const marks of mounted.values()) marks.destroy();
      mounted.clear();
    },
  };
}
