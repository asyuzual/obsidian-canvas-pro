import {label} from './language';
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

export async function mountDrawingEditor(
  app: App,
  canvasLeaf: WorkspaceLeaf,
  host: HTMLElement,
  file: TFile,
): Promise<DrawingEditor> {
  if (editing.has(file))
    throw new Error(
      label(
        '这张图已在另一个画布中编辑。',
        'This drawing is already open in another canvas.',
      ),
    );
  const {workspace, vault} = app;
  const split = new EmbeddedSplit(workspace, 'vertical');
  split.getRoot = () => canvasLeaf.getRoot();
  split.getContainer = () => canvasLeaf.getContainer();
  split.containerEl.classList.add('mod-visible', 'canvas-lod-drawing-split');
  host.appendChild(split.containerEl);
  editing.add(file);
  let leaf: WorkspaceLeaf | undefined;

  function detach() {
    if (
      leaf &&
      workspace.activeLeaf === leaf &&
      canvasLeaf.view.containerEl.isConnected
    )
      workspace.setActiveLeaf(canvasLeaf, {focus: false});
    try {
      leaf?.detach();
    } finally {
      split.containerEl.remove();
      editing.delete(file);
    }
  }

  try {
    leaf = workspace.createLeafInParent(split, 0);
    await leaf.setViewState(
      {
        type: 'excalidraw',
        state: {file: file.path, mode: 'edit', zoomToFit: true},
        active: false,
      },
      {history: false, focus: false},
    );
    await leaf.loadIfDeferred();
    const view = leaf.view as EditingView;
    const win = host.ownerDocument.defaultView!;
    const deadline = Date.now() + 20000;
    while (!view.isLoaded || !view.excalidrawAPI) {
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
      await new Promise<void>(resolve => win.setTimeout(resolve, 50));
    }
    if (!view.saveWithOutcome && !view.save)
      throw new Error(
        label(
          '当前 Excalidraw 版本未提供绘图保存接口。',
          'This version of Excalidraw does not support saving drawings here.',
        ),
      );
    view.excalidrawAPI.setActiveTool({type: 'freedraw'});

    // Detached leaves are absent from getLeavesOfType(). Forward external
    // changes to the same scene merge used by the normal Excalidraw view.
    const ref = vault.on('modify', changed => {
      if (changed === file && !view.consumeOwnWriteReloadSuppression?.())
        view.requestExternalSynchronization?.(file);
    });
    let closing: Promise<void> | undefined;
    let disposing = false;
    const release = () => {
      vault.offref(ref);
      detach();
    };
    return {
      close(dispose = false) {
        disposing ||= dispose;
        return (closing ??= (async () => {
          if (vault.getAbstractFileByPath(file.path) === file) {
            if (view.saveWithOutcome) {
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
          release();
        })().catch(error => {
          if (disposing) release();
          else closing = undefined;
          throw error;
        }));
      },
    };
  } catch (error) {
    detach();
    throw error;
  }
}
