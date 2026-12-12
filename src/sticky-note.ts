import {attempt} from './lifecycle';

export type Position = {x: number; y: number};
export const STICKY_SIZE = 220;

interface Note {
  nodeEl?: HTMLElement;
  isEditing?: boolean;
  startEditing?(): void;
}

interface Board {
  readonly: boolean;
  wrapperEl: HTMLElement;
  nodes: ReadonlyMap<string, Note>;
  edges?: ReadonlyMap<string, unknown>;
  selection?: ReadonlySet<Note>;
  posCenter(): Position;
  selectOnly(node: Note): void;
  importData(data: {nodes: object[]; edges: never[]}, replace: false): void;
  requestPushHistory: {run(): void};
  requestSave(): void;
}

export function canAddSticky(value: unknown): value is Board {
  const c = value as Partial<Board> | undefined;
  return !!(
    c?.readonly === false &&
    c.wrapperEl?.isConnected &&
    !c.wrapperEl.classList.contains('canvas-lod-inking') &&
    typeof c.nodes?.get === 'function' &&
    typeof c.posCenter === 'function' &&
    typeof c.importData === 'function' &&
    typeof c.requestSave === 'function' &&
    typeof c.requestPushHistory?.run === 'function' &&
    typeof c.selectOnly === 'function'
  );
}

/** Add a complete text node in one undo step. Creating a plain card first
 * would leave an unstyled empty card in the previous history snapshot. */
export function addSticky(canvas: unknown, pos?: Position) {
  if (!canAddSticky(canvas)) return false;
  const center = pos ?? canvas.posCenter();
  const x = Math.round(center.x - STICKY_SIZE / 2);
  const y = Math.round(center.y - STICKY_SIZE / 2);
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) return false;
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  if (canvas.nodes.get(id) || canvas.edges?.has(id)) return false;
  const data = {
    id,
    x,
    y,
    type: 'text',
    text: '',
    width: STICKY_SIZE,
    height: STICKY_SIZE,
    color: '3',
    canvasLodSticky: true,
  };
  canvas.requestPushHistory.run();
  // Some hosts can throw after inserting. Check membership before saving.
  attempt('insert sticky note', () =>
    canvas.importData({nodes: [data], edges: []}, false),
  );
  const note = canvas.nodes.get(id);
  if (!note) return false;
  canvas.requestSave();
  canvas.requestPushHistory.run();
  canvas.selectOnly(note);

  // Canvas mounts the editor on the next frame. Never steal focus after
  // a selection change, undo or file switch.
  const edit = () =>
    attempt('edit sticky note', () => {
      if (
        canAddSticky(canvas) &&
        canvas.nodes.get(id) === note &&
        (!canvas.selection || canvas.selection.has(note)) &&
        !note.isEditing
      )
        note.startEditing?.();
    });
  const win = note.nodeEl?.ownerDocument.defaultView;
  if (win) win.requestAnimationFrame(edit);
  else edit();
  return true;
}
