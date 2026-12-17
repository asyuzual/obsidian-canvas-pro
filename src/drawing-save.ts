import type {TFile, Vault} from 'obsidian';
import {label, pluginName} from './language';
import {attempt} from './lifecycle';

export interface DrawingView {
  getScene?(): {elements?: unknown[]; files?: object; appState?: object} | null;
  excalidrawAPI?: {
    setActiveTool?(tool: {type: 'freedraw'}): void;
    getSceneElements?(): readonly unknown[];
    getFiles?(): object;
  };
  saveWithOutcome?(): Promise<{status: string}>;
  save?(): Promise<void>;
}

/** The view's Markdown buffer can lag behind its live scene. Freeze the
 * elements and image data together before an unavoidable close starts. */
function snapshot(view: DrawingView) {
  const scene = attempt('drawing scene', () => view.getScene?.());
  const elements = scene?.elements ?? view.excalidrawAPI?.getSceneElements?.();
  if (!Array.isArray(elements)) return;
  return JSON.stringify({
    type: 'excalidraw',
    version: 2,
    source: pluginName,
    elements,
    appState: scene?.appState ?? {},
    files: scene?.files ?? view.excalidrawAPI?.getFiles?.() ?? {},
  });
}

type DrawingVault = Pick<Vault, 'getAbstractFileByPath' | 'create'>;

function saveError(reason: unknown): Error {
  if (reason instanceof Error) return reason;
  return new Error(
    typeof reason === 'string'
      ? reason
      : label('绘图未能保存。', 'Could not save the drawing.'),
  );
}

function requireOriginal(vault: DrawingVault, file: TFile) {
  if (vault.getAbstractFileByPath(file.path) !== file)
    throw new Error(
      label(
        '原绘图文件已移除。',
        'The original drawing is no longer available.',
      ),
    );
}

async function save(view: DrawingView, vault: DrawingVault, file: TFile) {
  requireOriginal(vault, file);
  if (typeof view.saveWithOutcome === 'function') {
    const {status} = await view.saveWithOutcome();
    if (
      ['persisted', 'unchanged', 'window-migration-persisted'].includes(status)
    )
      return;
  } else if (typeof view.save === 'function') {
    await view.save();
    return;
  }
  throw new Error(
    label(
      'Excalidraw 未能保存绘图，请重试。',
      'Excalidraw could not save this drawing. Try again.',
    ),
  );
}

/** A manual close can become mandatory while the same save is in flight.
 * Never detach until the original save or a separate recovery write succeeds. */
export function drawingCloser(
  view: DrawingView,
  vault: DrawingVault,
  file: TFile,
  detach: () => void,
) {
  let pending: Promise<string | undefined> | undefined;
  // Only undefined allows a read. Block reentry while reading and after detach.
  let frozen: string | undefined | null;
  let retryCopy = false;

  async function recover(data: string) {
    // Never overwrite or recreate the original, even after deletion or rename.
    const parent = file.path.slice(0, file.path.lastIndexOf('/') + 1);
    const folder =
      parent &&
      attempt('recovery folder', () =>
        vault.getAbstractFileByPath(parent.slice(0, -1)),
      )
        ? parent
        : '';
    // Leave room for the unique suffix even for long multibyte filenames.
    const base = Array.from(file.basename.replace(/\.excalidraw$/i, ''))
      .slice(0, 40)
      .join('');
    const path =
      folder + base + ' - recovery ' + crypto.randomUUID() + '.excalidraw';
    const copy = await vault.create(path, data);
    return copy.path;
  }

  return (force = false) => {
    // A host callback may synchronously request another close. Publish the
    // shared promise before calling the host, but still start saving now.
    let start: (() => void) | undefined;
    pending ??= new Promise<string | undefined>((resolve, reject) => {
      function fail(error: unknown) {
        pending = undefined;
        reject(saveError(error));
      }
      function complete(path?: string) {
        frozen = null;
        try {
          detach();
          resolve(path);
        } catch (error) {
          reject(saveError(error));
        }
      }
      function fallback(error?: unknown) {
        if (!frozen) return fail(error);
        retryCopy = true;
        void recover(frozen).then(complete, fail);
      }
      start = retryCopy
        ? fallback
        : () =>
            save(view, vault, file)
              .then(() => {
                // A deletion or replacement can race a successful write.
                requireOriginal(vault, file);
                complete();
              })
              .catch(fallback);
    });
    if (force && frozen === undefined) {
      frozen = null;
      frozen = attempt('drawing snapshot', () => snapshot(view));
    }
    start?.();
    return pending;
  };
}
