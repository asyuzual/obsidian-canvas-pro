import {attempt, Cleanup} from './lifecycle';

interface EditorDocument {
  readonly node: HTMLElement;
  readonly frame: HTMLIFrameElement;
  readonly root: HTMLElement;
}

type Binding = (() => void) | {refresh(): void; destroy(): void};
type EditorTool = (editor: EditorDocument) => Binding | undefined;

const EDITOR_FRAME =
  ':scope > .canvas-node-container > .canvas-node-content.markdown-embed > .markdown-embed-content > iframe.embed-iframe.is-controlled';

interface EditorState {
  root: HTMLElement;
  frame: HTMLIFrameElement;
  cleanup: Cleanup;
  updates: Array<() => void>;
}

/** One observer owns editor document identity. Each feature owns its effects. */
export class CardEditors {
  private readonly editors = new Map<HTMLElement, EditorState>();
  private readonly cleanup = new Cleanup();
  private closed = false;

  constructor(
    private readonly layer: HTMLElement,
    private readonly tools: Readonly<Record<string, EditorTool>>,
  ) {
    const observer = new layer.ownerDocument.defaultView!.MutationObserver(
      records => {
        const changed = new Set<HTMLElement>();
        for (const record of records) {
          const target = record.target as HTMLElement;
          if (target === layer) {
            for (const removed of Array.from(record.removedNodes))
              if (this.editors.has(removed as HTMLElement))
                changed.add(removed as HTMLElement);
            for (const added of Array.from(record.addedNodes))
              if (
                added.nodeType === 1 &&
                (added as Element).matches('.canvas-node.is-editing')
              )
                changed.add(added as HTMLElement);
          } else if (record.type === 'attributes') {
            if (
              this.editors.has(target) ||
              target.matches('.canvas-node.is-editing')
            )
              changed.add(target);
          } else {
            const node = target.closest<HTMLElement>('.canvas-node.is-editing');
            if (node) changed.add(node);
          }
        }
        for (const node of changed) this.syncEditor(node);
      },
    );
    try {
      this.cleanup.add(() => observer.disconnect());
      observer.observe(layer, {
        attributes: true,
        attributeFilter: ['class'],
        childList: true,
        subtree: true,
      });
      for (const node of Array.from(
        layer.querySelectorAll<HTMLElement>(':scope > .canvas-node.is-editing'),
      ))
        this.syncEditor(node);
      layer.addEventListener('load', this.onLoad, true);
      this.cleanup.add(() =>
        layer.removeEventListener('load', this.onLoad, true),
      );
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    this.cleanup.dispose();
    for (const editor of this.editors.values()) editor.cleanup.dispose();
    this.editors.clear();
  }

  private readonly onLoad = (event: Event) => {
    const node = (event.target as Element | null)?.closest?.<HTMLElement>(
      '.canvas-node.is-editing',
    );
    if (node) this.syncEditor(node);
  };

  private syncEditor(node: HTMLElement) {
    if (this.closed) return;
    const frame =
      node.parentElement === this.layer && node.classList.contains('is-editing')
        ? node.querySelector<HTMLIFrameElement>(EDITOR_FRAME)
        : null;
    const root = attempt(
      'editor document',
      () => frame?.contentDocument?.documentElement,
    );
    const previous = this.editors.get(node);
    if (previous && previous.root === root && previous.frame === frame) {
      for (const update of previous.updates) update();
      return;
    }
    if (previous) {
      this.editors.delete(node);
      previous.cleanup.dispose();
    }
    if (!root || !frame) return;
    const cleanup = new Cleanup();
    const updates: Array<() => void> = [];
    this.editors.set(node, {root, frame, cleanup, updates});

    // The caret and code editor also use this marker to recognize a card.
    const marker = 'canvas-lod-sized';
    cleanup.add(() => root.classList.remove(marker));
    attempt('editor document marker', () => root.classList.add(marker));
    for (const [name, attach] of Object.entries(this.tools)) {
      const binding = attempt(name, () => attach({node, frame, root}));
      if (!binding) continue;
      if (typeof binding === 'function') cleanup.add(binding);
      else {
        cleanup.add(() => binding.destroy());
        updates.push(() => attempt(name, () => binding.refresh()));
      }
    }
  }
}
