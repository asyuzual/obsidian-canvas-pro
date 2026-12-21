import {canObserve} from './canvas-method';

type Data = Record<string, unknown>;

/** Board-level drawing data needs an observable import for undo and reload.
 * Only card-bound ink also needs to observe clear and iterate all nodes. */
export interface DrawingStoreHost {
  data: Data;
  nodes: Pick<ReadonlyMap<string, unknown>, 'get'>;
  view: {file: unknown};
  readonly: boolean;
  history: {data: unknown[]; replace?(snapshot: Data): void};
  requestPushHistory: {run(): void};
  pushHistory(data: Data): void;
  getData(): Data;
  requestSave(pushHistory?: boolean): void;
  importData(...args: unknown[]): unknown;
}

export function supportsDrawingStore(
  value: unknown,
): value is DrawingStoreHost {
  const c = value as Partial<DrawingStoreHost> | null;
  return !!(
    c &&
    c.data &&
    typeof c.data === 'object' &&
    !Array.isArray(c.data) &&
    c.view &&
    typeof c.nodes?.get === 'function' &&
    Array.isArray(c.history?.data) &&
    typeof c.requestPushHistory?.run === 'function' &&
    typeof c.getData === 'function' &&
    typeof c.pushHistory === 'function' &&
    typeof c.requestSave === 'function' &&
    typeof c.importData === 'function' &&
    canObserve(c, 'importData')
  );
}

export interface DrawingSurface {
  canvasEl: HTMLElement;
  wrapperEl: HTMLElement;
  isHoldingSpace?: boolean;
  deselectAll?(): void;
}

export function supportsPointerInput(value: unknown): value is DrawingSurface {
  const c = value as Partial<DrawingSurface> | undefined;
  return !!(
    c?.canvasEl?.ownerDocument?.defaultView &&
    c.wrapperEl?.ownerDocument?.defaultView &&
    c.wrapperEl.parentElement &&
    typeof c.wrapperEl.setPointerCapture === 'function' &&
    typeof c.wrapperEl.hasPointerCapture === 'function' &&
    typeof c.wrapperEl.releasePointerCapture === 'function'
  );
}
