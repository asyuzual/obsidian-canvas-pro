import type {EditorState, Extension} from '@codemirror/state';
import type {DecorationSet, EditorView, ViewUpdate} from '@codemirror/view';
import {
  codeLanguages,
  detectCode,
  tokenizeCode,
  type CodeLanguage,
} from './code-language';
import {visibleFences} from './code-fences';
import {label} from './language';
import {attempt} from './lifecycle';

type ViewModule = typeof import('@codemirror/view');
type Tree = Parameters<typeof visibleFences>[1];
type Analysis = {lang: CodeLanguage; tokens: ReturnType<typeof tokenizeCode>};

function target(view: EditorView) {
  return (
    view.dom.closest('.canvas-lod-margin-editor') ||
    (view.dom.ownerDocument.documentElement.classList.contains(
      'canvas-lod-sized',
    ) &&
      view.dom.closest('.markdown-source-view.mod-inside-iframe'))
  );
}

export function codeEditor(
  cm = require('@codemirror/view') as ViewModule,
  state = require('@codemirror/state') as typeof import('@codemirror/state'),
  language = require('@codemirror/language') as {
    syntaxTree: (state: EditorState) => Tree;
  },
): Extension {
  if (
    !cm.ViewPlugin ||
    !cm.WidgetType ||
    !cm.Decoration ||
    !state.StateEffect ||
    !language.syntaxTree
  )
    return [];
  const refresh = state.StateEffect.define<DecorationSet>();
  class Picker extends cm.WidgetType {
    constructor(readonly lang: CodeLanguage) {
      super();
    }
    eq(other: Picker) {
      return this.lang === other.lang;
    }

    toDOM(view: EditorView) {
      const doc = view.dom.ownerDocument;
      const select = doc.createElement('select');
      select.className = 'canvas-lod-code-picker';
      select.ariaLabel = label(
        '指定并写入代码块语言',
        'Set code fence language',
      );
      const option = (value: string, text: string) => {
        const item = doc.createElement('option');
        item.value = value;
        item.textContent = text;
        select.append(item);
      };
      option(
        '',
        this.lang === 'text'
          ? label('自动', 'Auto')
          : label('自动 · ', 'Auto · ') + codeLanguages[this.lang],
      );
      for (const [id, name] of Object.entries(codeLanguages))
        option(id, id === 'text' ? label('纯文本', name) : name);
      for (const event of ['pointerdown', 'mousedown', 'click', 'keydown'])
        select.addEventListener(event, e => e.stopPropagation());
      select.addEventListener('change', () => {
        const id = select.value;
        select.value = '';
        if (
          !select.isConnected ||
          !target(view) ||
          !Object.prototype.hasOwnProperty.call(codeLanguages, id) ||
          view.state.readOnly
        )
          return;
        const line = view.state.doc.lineAt(view.posAtDOM(select));
        const fence = /^[ \t]*(?:`{3,}|~{3,})[ \t]*$/.test(line.text);
        if (!fence) return;
        // Automatic detection is paint-only. An explicit choice is one
        // ordinary undoable edit of the fence in the active editor.
        view.dispatch({
          changes: {from: line.from + line.text.trimEnd().length, insert: id},
          userEvent: 'input',
        });
        view.focus();
      });
      return select;
    }
  }
  return cm.ViewPlugin.fromClass(
    class {
      decorations = cm.Decoration.none;
      cache = new Map<string, Analysis>();
      timer?: number;
      active = false;
      readonly win: Window;
      constructor(readonly view: EditorView) {
        this.win = view.dom.ownerDocument.defaultView!;
        // Embedded editors can be constructed before entering their iframe.
        this.schedule(0);
      }
      schedule(delay: number) {
        this.win.clearTimeout(this.timer);
        this.timer = this.win.setTimeout(() => {
          this.active = !!target(this.view);
          if (!this.active) return;
          attempt('code block highlighting', () => this.render());
        }, delay);
      }
      update(u: ViewUpdate) {
        if (!this.active && !(u.focusChanged && target(this.view))) return;
        for (const t of u.transactions)
          for (const effect of t.effects)
            if (effect.is(refresh)) {
              this.decorations = effect.value;
              return;
            }
        if (u.docChanged) this.decorations = this.decorations.map(u.changes);
        if (
          u.docChanged ||
          u.viewportChanged ||
          (!this.active && u.focusChanged) ||
          language.syntaxTree(u.startState) !== language.syntaxTree(u.state)
        )
          this.schedule(u.docChanged ? 140 : 45);
      }
      render() {
        const {state: current, viewport} = this.view;
        const tree = language.syntaxTree(current);
        const blocks = visibleFences(current.doc, tree, viewport);
        if (!blocks.length && !this.decorations.size && !this.cache.size)
          return;
        const next = new Map<string, Analysis>();
        const ranges = [];
        for (const {header, from, source} of blocks) {
          let entry = next.get(source) ?? this.cache.get(source);
          if (!entry) {
            const lang = detectCode(source);
            entry = {lang, tokens: tokenizeCode(source, lang)};
          }
          next.set(source, entry);
          if (!current.readOnly)
            ranges.push(
              cm.Decoration.widget({
                widget: new Picker(entry.lang),
                side: 1,
              }).range(header),
            );
          for (const token of entry.tokens)
            ranges.push(
              cm.Decoration.mark({
                class: 'canvas-lod-code-' + token.kind,
              }).range(from + token.from, from + token.to),
            );
        }
        this.cache = next;
        this.view.dispatch({
          effects: refresh.of(cm.Decoration.set(ranges, true)),
        });
      }
      destroy() {
        this.win.clearTimeout(this.timer);
        this.cache.clear();
      }
    },
    {decorations: v => v.decorations},
  );
}
