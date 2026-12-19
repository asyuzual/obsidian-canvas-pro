import type {FileView, TFile, View} from 'obsidian';
import {attempt} from './lifecycle';

interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

interface CanvasView extends FileView {
  canvas?: Partial<Viewport> & {
    setViewport?(x: number, y: number, zoom: number): void;
  };
}

export interface Visit {
  file: TFile;
  viewport?: Viewport;
}

export function canvasFile(view: View) {
  return view.getViewType() === 'canvas' ? (view as FileView).file : null;
}

// Canvas uses log2 zoom. Zero and negative values are valid.
function coordinates(value: unknown): Viewport | undefined {
  const point = value as Viewport | undefined;
  if (!point) return;
  const {x, y, zoom} = point;
  if ([x, y, zoom].every(Number.isFinite)) return {x, y, zoom};
  return;
}

function capture(view: View) {
  return (
    attempt('canvas view state', () =>
      coordinates(view.getState()?.viewState),
    ) ??
    attempt('canvas position', () => coordinates((view as CanvasView).canvas))
  );
}

export function restoreVisit(view: View, visit: Visit) {
  if (view.leaf.view !== view || canvasFile(view) !== visit.file) return;
  const point = visit.viewport;
  if (!point) return false;
  const current = capture(view);
  const {x, y, zoom} = point;
  if (current?.x === x && current.y === y && current.zoom === zoom) return true;
  return (
    attempt('canvas viewport', () => {
      const canvas = (view as CanvasView).canvas;
      if (typeof canvas?.setViewport !== 'function') return false;
      canvas.setViewport(x, y, zoom);
      return true;
    }) ?? false
  );
}

/** One route per leaf. Keep TFile references so renames follow the file and
 * a new file created at a deleted parent's path cannot inherit its position. */
export class NestedHistory {
  private current?: TFile;
  private readonly forward: {parent: Visit; child: TFile}[] = [];
  readonly parents: Visit[] = [];
  opening = false;

  /** Match native Back/Forward only along this tab's recorded path. */
  sync(file: TFile): Visit | undefined {
    if (this.opening || file === this.current) return;
    let previous = this.current;
    this.current = file;
    if (!previous) return;
    // Prefer the nearest ancestor when a cycle makes the direction ambiguous.
    const next = this.forward[this.forward.length - 1];
    if (
      next?.child === file &&
      next.parent.file === previous &&
      !this.parents.some(visit => visit.file === file)
    ) {
      this.parents.push(next.parent);
      this.forward.pop();
      return;
    }
    while (this.parents.length) {
      const visit = this.parents.pop()!;
      this.forward.push({parent: visit, child: previous});
      if (visit.file === file) return visit;
      previous = visit.file;
    }
    this.forward.length = 0;
    return;
  }

  async navigate(view: View, file: TFile, ancestor?: Visit) {
    const leaf = view.leaf;
    const source = canvasFile(view);
    if (!source || leaf.view !== view || this.opening) return;
    if (!ancestor && file === source) return;
    this.sync(source);
    const index = ancestor ? this.parents.indexOf(ancestor) : -1;
    if (ancestor && (index < 0 || ancestor.file !== file)) return;
    const available = () =>
      view.app.vault.getAbstractFileByPath(file.path) === file;
    if (!available()) throw new Error('Canvas unavailable');

    const origin = {file: source, viewport: capture(view)};
    this.opening = true;
    try {
      const viewState = ancestor?.viewport;
      if (file !== source)
        await leaf.openFile(file, {
          active: true,
          state: viewState ? {viewState} : undefined,
        });
      // file-open can fire synchronously and the view itself may be replaced.
      // Only commit the route if the destination is still the requested file.
      if (canvasFile(leaf.view) !== file || !available()) return;
      this.current = file;
      this.forward.length = 0;
      if (ancestor) this.parents.length = index;
      else this.parents.push(origin);
      return ancestor;
    } finally {
      this.opening = false;
    }
  }
}
