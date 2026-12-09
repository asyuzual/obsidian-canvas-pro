import {label} from './language';
import {attempt, Cleanup} from './lifecycle';
import {WorkspaceSplit} from 'obsidian';
import type {App, TFile, View, Workspace, WorkspaceLeaf} from 'obsidian';

interface EditingView extends View {
  isLoaded?: boolean;
  excalidrawAPI?: {setActiveTool(tool: {type: 'freedraw'}): void};
  saveWithOutcome?(): Promise<{status: string}>;
  save?(): Promise<void>;
  consumeOwnWriteReloadSuppression?(): boolean;
  requestExternalSynchronization?(file: TFile): void;
}

// Obsidian exposes the split class and leaf factory. Its runtime constructor
// and containerEl are also used by Excalidraw's own Markdown embed editor.
const EmbeddedSplit = WorkspaceSplit as unknown as new (
  workspace: Workspace,
  direction: 'vertical',
) => WorkspaceSplit & {containerEl: HTMLElement};

const editing = new WeakSet<TFile>();

export interface DrawingEditor {
  close(dispose?: boolean): Promise<void>;
}

// Check the bridge before asking Excalidraw to create a file. Existing
// drawings can still be opened if its separate creation API is unavailable.
export function supportsDrawingEditor(app: App, leaf: WorkspaceLeaf) {
  return (
    typeof EmbeddedSplit === 'function' &&
    typeof app.workspace.createLeafInParent === 'function' &&
    typeof leaf?.getRoot === 'function' &&
    typeof leaf.getContainer === 'function' &&
    typeof app.vault.getAbstractFileByPath === 'function'
  );
}

export async function mountDrawingEditor(
  app: App,
  canvasLeaf: WorkspaceLeaf,
  host: HTMLElement,
  file: TFile,
  panel: Cleanup,
): Promise<DrawingEditor> {
  if (editing.has(file))
    throw new Error(
      label(
        '这张图已在另一个画布中编辑。',
        'This drawing is already open in another canvas.',
      ),
    );
  const {workspace, vault} = app;
  const resources = new Cleanup();
  // A canvas can close while the leaf is still waiting for Excalidraw.
  // Once mounted, only close() may detach the leaf, after attempting save.
  let mounted = false;
  panel.add(() => {
    if (!mounted) resources.dispose();
  });
  editing.add(file);
  resources.add(() => editing.delete(file));
  try {
    const split = new EmbeddedSplit(workspace, 'vertical');
    resources.add(() => split.containerEl.remove());
    split.getRoot = () => canvasLeaf.getRoot();
    split.getContainer = () => canvasLeaf.getContainer();
    split.containerEl.classList.add('mod-visible', 'canvas-lod-drawing-split');
    host.appendChild(split.containerEl);
    const leaf = workspace.createLeafInParent(split, 0);
    resources.add(() => leaf.detach());
    resources.add(() => {
      if (
        workspace.activeLeaf === leaf &&
        canvasLeaf.view.containerEl.isConnected
      )
        workspace.setActiveLeaf(canvasLeaf, {focus: false});
    });
    await leaf.setViewState(
      {
        type: 'excalidraw',
        state: {file: file.path, mode: 'edit', zoomToFit: true},
        active: false,
      },
      {history: false, focus: false},
    );
    if (host.isConnected && typeof leaf.loadIfDeferred === 'function')
      await leaf.loadIfDeferred();
    const view = leaf.view as EditingView;
    const win = host.ownerDocument.defaultView!;
    const deadline = Date.now() + 20000;
    while (true) {
      if (
        !host.isConnected ||
        leaf.view !== view ||
        view.getViewType() !== 'excalidraw' ||
        Date.now() >= deadline
      )
        throw new Error(
          label(
            'Excalidraw 绘图编辑器尚未就绪。',
            'The Excalidraw editor is not ready yet.',
          ),
        );
      if (view.isLoaded !== false && view.excalidrawAPI) break;
      await new Promise<void>(resolve => win.setTimeout(resolve, 50));
    }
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
    attempt('Excalidraw default tool', () =>
      view.excalidrawAPI?.setActiveTool?.({type: 'freedraw'}),
    );

    // Detached leaves are absent from getLeavesOfType(). Forward external
    // changes to the same scene merge used by the normal Excalidraw view.
    if (typeof view.requestExternalSynchronization === 'function') {
      const ref = vault.on('modify', changed => {
        if (changed !== file) return;
        attempt('Excalidraw synchronization', () => {
          if (!view.consumeOwnWriteReloadSuppression?.())
            view.requestExternalSynchronization?.(file);
        });
      });
      resources.add(() => vault.offref(ref));
    }
    mounted = true;
    let closing: Promise<void> | undefined;
    let disposing = false;
    return {
      close(dispose = false) {
        disposing ||= dispose;
        return (closing ??= (async () => {
          if (vault.getAbstractFileByPath(file.path) === file) {
            if (typeof view.saveWithOutcome === 'function') {
              const {status} = await view.saveWithOutcome();
              if (
                status !== 'persisted' &&
                status !== 'unchanged' &&
                status !== 'window-migration-persisted'
              )
                throw new Error(
                  label(
                    'Excalidraw 还没有保存这张图，请再试一次。',
                    'Excalidraw has not saved this drawing yet. Try again.',
                  ),
                );
            } else {
              await view.save!();
            }
          }
          resources.dispose();
        })().catch(error => {
          if (disposing) resources.dispose();
          else closing = undefined;
          throw error;
        }));
      },
    };
  } catch (error) {
    resources.dispose();
    throw error;
  }
}
