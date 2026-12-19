import type {App, Editor} from 'obsidian';
import {attempt} from './lifecycle';

export interface MarginDraft {
  read(): string;
  focus(): void;
  destroy(): void;
}

// A focusout (including a window switch) may precede compositionend.
// Only the IME can confirm that a candidate has become committed text.
export function watchComposition(
  panel: HTMLElement,
  cancel: () => void,
  changed: () => void,
) {
  let composing = false;
  panel.addEventListener(
    'compositionstart',
    () => {
      composing = true;
      cancel();
      panel.classList.add('canvas-lod-composing');
    },
    true,
  );
  panel.addEventListener(
    'compositionend',
    () => {
      composing = false;
      panel.classList.remove('canvas-lod-composing');
      changed();
    },
    true,
  );
  return () => composing;
}

interface MarkdownEmbed {
  editable: boolean;
  text: string;
  editMode?: {sourceMode: boolean; toggleSource(): void};
  editor?: Editor;
  load(): void;
  unload(): void;
  set(text: string): void;
  showEditor(): void;
}

type BaseEmbed = new (
  app: App,
  container: HTMLElement,
  file: null,
) => MarkdownEmbed;

// Both text and Markdown file cards subclass the same native Markdown
// container. Only use the file-less base, never the card or file subclass.
function embedBase(child: unknown): BaseEmbed | undefined {
  if (!child || typeof child !== 'object') return;
  const prototype = Reflect.getPrototypeOf(child);
  const base = (prototype && Reflect.getPrototypeOf(prototype)) as Record<
    string,
    unknown
  > | null;
  if (
    !base ||
    typeof base.constructor !== 'function' ||
    'loadFile' in base ||
    'getFoldInfo' in base ||
    !['showEditor', 'showPreview', 'destroyEditor', 'set', 'save'].every(
      name =>
        typeof Object.getOwnPropertyDescriptor(base, name)?.value ===
        'function',
    ) ||
    typeof base.load !== 'function' ||
    typeof base.unload !== 'function'
  )
    return;
  return base.constructor as BaseEmbed;
}

/** This editor owns only a draft. The panel is the sole writer and still
 * checks the source card and its previous note before saving anything. */
export function marginLive(
  app: App,
  child: unknown,
  container: HTMLElement,
  text: string,
  locked: boolean,
  name: string,
  changed?: () => void,
): MarginDraft | undefined {
  const Base = embedBase(child);
  if (!Base) return;
  class Draft extends Base {
    save(value: string) {
      this.text = value;
      if (ready) changed?.();
    }
    getFoldInfo() {
      return null;
    }
    onMarkdownFold() {}
    applyScope() {}
  }
  let ready = false;
  const embed = new Draft(app, container, null);
  const destroy = () => embed.unload();
  try {
    embed.editable = !locked;
    embed.load();
    if (locked) {
      embed.set(text);
      container.tabIndex = -1;
      ready = true;
      return {
        read: () => text,
        focus: () => container.focus({preventScroll: true}),
        destroy,
      };
    }
    embed.text = text;
    embed.showEditor();
    const {editor, editMode} = embed;
    if (!editor || !editMode) return;
    // A vault may default to Source mode. Change only the embedded editor.
    if (editMode.sourceMode) editMode.toggleSource();
    const content = container.querySelector('.cm-editor .cm-content');
    if (!content || editMode.sourceMode) return;
    content.setAttribute('aria-label', name);
    const original = editor.getValue();
    if (original !== text.replace(/\r\n?/g, '\n')) return;
    ready = true;
    return {
      read() {
        const current = editor.getValue();
        return current === original ? text : current;
      },
      focus: () => editor.focus(),
      destroy,
    };
  } finally {
    if (!ready) attempt('unload margin editor', destroy);
  }
}
