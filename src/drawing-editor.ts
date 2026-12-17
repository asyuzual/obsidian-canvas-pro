import {label} from './language';
import {checkDrawingAPI, DrawingLoad, notReady} from './drawing-load';
import {drawingCloser} from './drawing-save';
import type {DrawingView} from './drawing-save';
import {attempt, Cleanup} from './lifecycle';
import {View, WorkspaceSplit} from 'obsidian';
import type {App, TFile, Workspace, WorkspaceLeaf} from 'obsidian';

interface EditingView extends View, DrawingView {
  file?: TFile | null;
  isLoaded?: boolean;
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
  check(): void;
  close(dispose?: boolean): Promise<string | undefined>;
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
  loading = new DrawingLoad(panel, host.win),
): Promise<DrawingEditor> {
  loading.check();
  if (editing.has(file))
    throw new Error(
      label(
        '这张图已在另一个画布中编辑。',
        'This drawing is already open in another canvas.',
      ),
    );
  const {workspace, vault} = app;
  const resources = new Cleanup();
  // Until the panel accepts input its cleanup owns the leaf. Afterwards
  // the panel can only be disposed following a successful close or recovery.
  panel.add(() => resources.dispose());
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
        workspace.getActiveViewOfType(View)?.leaf === leaf &&
        canvasLeaf.view.containerEl.isConnected
      )
        workspace.setActiveLeaf(canvasLeaf, {focus: false});
    });
    const path = file.path;
    await loading.wait(
      leaf.setViewState(
        {
          type: 'excalidraw',
          state: {file: file.path, mode: 'edit', zoomToFit: true},
          active: false,
        },
        {history: false, focus: false},
      ),
    );
    loading.check();
    if (host.isConnected && typeof leaf.loadIfDeferred === 'function')
      await loading.wait(leaf.loadIfDeferred());
    const view = leaf.view as EditingView;
    function checkView() {
      if (
        !host.isConnected ||
        file.path !== path ||
        vault.getAbstractFileByPath(path) !== file ||
        leaf.view !== view ||
        view.getViewType() !== 'excalidraw' ||
        (view.file && view.file !== file)
      )
        throw notReady();
    }
    function check() {
      checkView();
      checkDrawingAPI(view, file);
    }
    while (view.isLoaded === false || !view.excalidrawAPI) {
      loading.check();
      checkView();
      await loading.wait(
        new Promise<void>(resolve => host.win.setTimeout(resolve, 50)),
      );
    }
    loading.check();
    check();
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
    return {
      check,
      close: drawingCloser(view, vault, file, () => resources.dispose()),
    };
  } catch (error) {
    resources.dispose();
    throw error;
  }
}
