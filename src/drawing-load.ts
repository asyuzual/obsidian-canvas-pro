import type {TFile} from 'obsidian';
import type {DrawingView} from './drawing-save';
import {label} from './language';
import type {Cleanup} from './lifecycle';

/** Keep local time and the original filename format in every locale. */
export function drawingFileName(date: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
  ].join('-');
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map(pad)
    .join('.');
  return label('手绘 ', 'Drawing ') + day + ' ' + time + '.excalidraw.md';
}

export function notReady() {
  return new Error(
    label(
      'Excalidraw 绘图编辑器尚未就绪。',
      'The Excalidraw editor is not ready yet.',
    ),
  );
}

/** Recheck before insertion. The host can replace a previously ready view. */
export function checkDrawingAPI(
  view: DrawingView & {isLoaded?: boolean; file?: TFile | null},
  file: TFile,
) {
  if (
    view.isLoaded === false ||
    !view.excalidrawAPI ||
    ('file' in view && view.file !== file)
  )
    throw notReady();
  if (
    typeof view.saveWithOutcome !== 'function' &&
    typeof view.save !== 'function'
  )
    throw new Error(
      label(
        '当前 Excalidraw 版本未提供绘图保存接口。',
        'This version of Excalidraw does not support saving drawings here.',
      ),
    );
}

/** One deadline for creation, leaf setup and API readiness. Host promises
 * cannot be cancelled, so never resume a cancelled operation on late success. */
export class DrawingLoad {
  private readonly deadline = Date.now() + 20000;
  private interrupt?: () => void;
  cancelled = false;

  constructor(
    panel: Cleanup,
    private readonly win: Pick<Window, 'setTimeout' | 'clearTimeout'>,
  ) {
    panel.add(() => {
      this.cancelled = true;
      this.interrupt?.();
    });
  }

  check() {
    if (this.cancelled || Date.now() >= this.deadline) throw notReady();
  }

  async wait<T>(operation: Promise<T>) {
    let timer: number | undefined;
    try {
      const result = await Promise.race([
        operation,
        new Promise<never>((_, reject) => {
          this.interrupt = () => reject(notReady());
          if (this.cancelled) this.interrupt();
          else
            timer = this.win.setTimeout(
              this.interrupt,
              this.deadline - Date.now(),
            );
        }),
      ]);
      this.check();
      return result;
    } finally {
      this.win.clearTimeout(timer);
      this.interrupt = undefined;
    }
  }
}

// Command checks can run on every palette open. Inspect exactly one live
// selection and never scan the board to find a drawing.
export function selectedDrawingCard<T extends DrawingTarget>(canvas: {
  readonly: boolean;
  nodes: ReadonlyMap<string, T>;
  selection: ReadonlySet<T>;
}): {node: T; text?: string} | undefined {
  if (canvas.readonly || canvas.selection.size !== 1) return;
  const node = canvas.selection.values().next().value;
  if (
    !node ||
    node.isEditing ||
    canvas.nodes.get(node.id) !== node ||
    typeof node.getData !== 'function'
  )
    return;
  const {type, text} = node.getData();
  return type === 'text' || type === 'file' ? {node, text} : undefined;
}

interface DrawingTarget {
  id: string;
  file?: TFile;
  isEditing?: boolean;
  getData(): {type: string; text?: string; subpath?: string};
}

/** Capture values, not mutable Canvas data or TFile.stat references. */
export function drawingTarget(
  node: DrawingTarget | undefined,
  source: TFile,
  canvas: {readonly: boolean; nodes: Map<string, DrawingTarget>},
  lookup: (path: string) => unknown,
) {
  const path = source.path;
  const id = node?.id;
  const note = node?.file;
  const notePath = note?.path;
  const modified = note?.stat.mtime;
  const size = note?.stat.size;
  const {type, text, subpath} = node?.getData() ?? {};
  return (current: TFile | null) => {
    const data = node?.getData();
    if (
      canvas.readonly ||
      current !== source ||
      source.path !== path ||
      lookup(path) !== source ||
      (node &&
        (node.id !== id ||
          canvas.nodes.get(node.id) !== node ||
          node.isEditing)) ||
      node?.file !== note ||
      data?.type !== type ||
      data?.text !== text ||
      data?.subpath !== subpath ||
      (note &&
        (note.path !== notePath ||
          lookup(note.path) !== note ||
          note.stat.mtime !== modified ||
          note.stat.size !== size))
    )
      throw new Error(
        label(
          '原画布或卡片已更改，请重试。',
          'The original canvas or card has changed. Try again.',
        ),
      );
  };
}
