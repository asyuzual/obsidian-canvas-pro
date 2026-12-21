import type {Text} from '@codemirror/state';
import {HeaderWriter, tableState} from './table-state';
import type {EditorView, ViewUpdate} from '@codemirror/view';
import {Notice} from 'obsidian';
import {watchImportedCards, type InitialCards} from './canvas-import';
import {label} from './language';
import {attempt, Cleanup} from './lifecycle';
import {cardPreview} from './native-zoom';
import {
  readHeaders,
  remapHeaders,
  tableInsertion,
  toggleHeader,
  type TableHeader,
} from './table-headers';
import {tableToolbar} from './table-toolbar';

let history: ReturnType<typeof tableState> | undefined;
export function tableExtension(...modules: Parameters<typeof tableState>) {
  history = tableState(...modules);
  return history.extension;
}

interface CardData {
  type: string;
  text?: string;
  canvasLodTableHeaders?: unknown;
}
interface Card {
  id: string;
  nodeEl: HTMLElement;
  isEditing?: boolean;
  getData(): CardData;
  setData(data: CardData): void;
  child?: {
    editor?: {cm?: EditorView};
    editMode?: {sourceMode?: boolean};
    previewMode?: {
      renderer?: {
        text?: string;
        lastText?: string;
        sections?: {start?: {line: number}; el?: HTMLElement}[];
      };
    };
  };
}
interface Board {
  readonly: boolean;
  view: {file: unknown};
  wrapperEl: HTMLElement;
  canvasEl: HTMLElement;
  selection: ReadonlySet<Card>;
  nodes: ReadonlyMap<string, Card>;
  menu?: {render?(): void};
  requestPushHistory: {run(): void};
  requestSave(): void;
}

// Only the OUTER Markdown document knows the position of each table. A cell
// can have its own CodeMirror instance, with coordinates starting at zero.
const mounted = new WeakMap<HTMLElement, (update: ViewUpdate) => void>();
export function updateCardTables(update: ViewUpdate) {
  const handler = mounted.get(update.view.dom);
  if (handler) attempt('update tables', () => handler(update));
}

export function paintTable(table: HTMLElement, header?: TableHeader) {
  table.classList.toggle('canvas-lod-table-body', header?.row === false);
  table.classList.toggle('canvas-lod-table-column', header?.column === true);
}

function clear(root: Element | null) {
  root
    ?.querySelectorAll<HTMLElement>(
      'table.canvas-lod-table-body,table.canvas-lod-table-column',
    )
    .forEach(table => paintTable(table));
}

// Obsidian renders only the visible sections of long notes. Match by source
// line, never by the order of the DOM nodes currently in the viewport.
function previewTables(board: Board, initial?: InitialCards) {
  function watch(card: Card) {
    const win = card.nodeEl.ownerDocument.defaultView!;
    let frame = 0;
    // An edit above the table can reuse its entire DOM. The parser updates
    // section line numbers asynchronously without inserting any new nodes.
    function paintPreview(retries: number) {
      if (card.isEditing) return;
      const renderer = card.child?.previewMode?.renderer;
      const preview = cardPreview(card.nodeEl);
      if (!preview || !renderer) return;
      if (
        retries &&
        typeof renderer.text === 'string' &&
        renderer.text !== renderer.lastText
      ) {
        frame = win.requestAnimationFrame(() =>
          attempt('table layout', () => paintPreview(retries - 1)),
        );
        return;
      }
      const records = readHeaders(card.getData().canvasLodTableHeaders);
      const byLine = new Map(records?.map(h => [h.line, h]));
      for (const {start, el} of renderer.sections ?? []) {
        if (!el?.classList.contains('el-table') || !preview.contains(el))
          continue;
        const table = el.querySelector<HTMLElement>(':scope > table');
        if (table)
          paintTable(table, start ? byLine.get(start.line) : undefined);
      }
    }
    const refresh = () => {
      win.cancelAnimationFrame(frame);
      attempt('table preview', () => paintPreview(24));
    };
    const observer = new win.MutationObserver(refresh);
    observer.observe(card.nodeEl, {childList: true, subtree: true});
    return {
      card,
      refresh,
      destroy() {
        observer.disconnect();
        win.cancelAnimationFrame(frame);
        clear(cardPreview(card.nodeEl));
      },
    };
  }
  const watches = new Map<string, ReturnType<typeof watch>>();
  function forget(id: string) {
    const entry = watches.get(id);
    watches.delete(id);
    entry?.destroy();
  }
  function refresh(card: Card, data = card.getData()) {
    const current = watches.get(card.id);
    if (
      data.type !== 'text' ||
      !readHeaders(data.canvasLodTableHeaders)?.length ||
      !card.nodeEl
    ) {
      if (current) forget(card.id);
      return;
    }
    if (current?.card !== card) {
      forget(card.id);
      watches.set(card.id, watch(card));
    }
    watches.get(card.id)?.refresh();
  }
  const stop = watchImportedCards(
    board,
    (card, read) => refresh(card, read(card)),
    {
      changed: replace => {
        if (!replace) return;
        for (const [id, entry] of watches)
          if (board.nodes.get(id) !== entry.card) forget(id);
      },
      missing: forget,
      initial,
    },
  );
  return {
    refresh,
    destroy() {
      stop();
      for (const id of watches.keys()) forget(id);
    },
  };
}

// Insert only at an empty selection. Keep both halves of a split paragraph
// and enough separation for Obsidian to recognize a Markdown table.
function insertGrid(view: EditorView, model?: ReturnType<typeof tableState>) {
  const {doc, selection} = view.state;
  const at = selection.main.head;
  if (
    !selection.main.empty ||
    selection.ranges.length !== 1 ||
    view.state.readOnly
  )
    return;
  const {insert, cursor, line} = tableInsertion(doc, at);
  view.dispatch({
    effects: model?.toggle(line, 'row'),
    changes: {from: at, insert},
    selection: {anchor: cursor},
    scrollIntoView: true,
    userEvent: 'input',
  });
  if (view.state.doc.sliceString(at, at + insert.length) !== insert) return;
  return view.state.doc.lineAt(cursor).number - 1;
}

export function installCardTables(value: unknown, initial?: InitialCards) {
  const board = value as Board;
  if (
    !board?.wrapperEl ||
    !board.selection ||
    !board.nodes?.get ||
    !board.view ||
    typeof board.requestSave !== 'function' ||
    typeof board.requestPushHistory?.run !== 'function'
  )
    return null;
  const preview = previewTables(board, initial);

  function attach(node: HTMLElement, frame: HTMLIFrameElement) {
    const source = Array.from(board.selection).find(c => c.nodeEl === node);
    const rootDoc = frame.contentDocument;
    if (
      !rootDoc ||
      !source ||
      source.getData?.().type !== 'text' ||
      typeof source.setData !== 'function'
    )
      return;
    const card = source;
    const doc = rootDoc;
    const win = doc.defaultView!;
    const file = board.view.file;
    const cleanup = new Cleanup();
    let scheduled = 0;
    let view: EditorView | undefined;
    let composing = false;
    let focusFirst: number | undefined;

    const enabled = () =>
      !board.readonly &&
      !composing &&
      board.view.file === file &&
      board.nodes.get(card.id) === card &&
      board.selection.has(card) &&
      card.isEditing &&
      !board.wrapperEl.classList.contains('canvas-lod-inking') &&
      !board.canvasEl.classList.contains('canvas-lod-recalling');
    const tools = tableToolbar(
      board.wrapperEl,
      () => board.menu?.render?.(),
      action => {
        if (!attempt('table action', () => apply(action)))
          new Notice(
            label(
              '表格已变化，请重新选择单元格。',
              'The table changed. Select a cell again.',
            ),
          );
      },
    );
    cleanup.add(() => tools.destroy());

    let writer: HeaderWriter | undefined;
    let headers: TableHeader[] | undefined;
    let model: typeof history;
    let composition: {doc: Text; headers: TableHeader[]} | undefined;
    let saved = true;

    function connect(cm?: EditorView) {
      if (view) mounted.delete(view.dom);
      view = cm?.dom.ownerDocument === doc ? cm : undefined;
      writer = undefined;
      model = undefined;
      composition = undefined;
      if (!view) return;
      const data = card.getData();
      headers = readHeaders(data.canvasLodTableHeaders);
      if (!headers || data.type !== 'text') return;
      const editor = view;
      writer = new HeaderWriter(
        {
          getData: () => card.getData(),
          setData: data => card.setData(data),
          history: () => board.requestPushHistory.run(),
          save: () => board.requestSave(),
          refresh: () => preview.refresh(card),
          writable: () =>
            !board.readonly &&
            !editor.state.readOnly &&
            board.view.file === file &&
            board.nodes.get(card.id) === card &&
            (!card.isEditing || card.child?.editor?.cm === editor),
        },
        headers,
        data.text,
      );
      if (history) {
        const initial = headers;
        const extension = history;
        attempt('attach table history', () =>
          editor.dispatch(extension.seed(initial)),
        );
        if (history.read(editor.state) === initial) model = history;
      }
      mounted.set(view.dom, update);
    }

    function flush(previous?: Text) {
      if (!view || !writer || !headers || composing) return;
      saved = writer.sync(headers, view.state.doc, previous);
    }

    function update(u: ViewUpdate) {
      if (u.view !== view || !headers) return;
      const next =
        model?.read(u.state) ??
        (u.docChanged
          ? remapHeaders(headers, u.startState.doc, u.state.doc, u.changes)
          : headers);
      const changed = headers !== next;
      headers = next;
      if (u.docChanged || changed) flush(u.startState.doc);
      if (
        changed ||
        u.docChanged ||
        u.selectionSet ||
        u.viewportChanged ||
        u.focusChanged
      )
        schedule();
    }
    function inspect() {
      const cm = card.child?.editor?.cm;
      if (cm !== view) connect(cm);
      if (
        !view ||
        !headers ||
        view.state.readOnly ||
        card.child?.editMode?.sourceMode
      )
        return;
      const byLine = new Map(headers.map(h => [h.line, h]));
      const {doc: text, selection} = view.state;
      const cursor = text.lineAt(selection.main.head).number - 1;
      let current: TableHeader | undefined;
      for (const table of Array.from(
        view.contentDOM.querySelectorAll<HTMLTableElement>(
          ':scope > .cm-table-widget > .table-wrapper > table.table-editor',
        ),
      )) {
        const line = text.lineAt(view.posAtDOM(table)).number - 1;
        const header = byLine.get(line);
        paintTable(table, header);
        if (
          table.contains(doc.activeElement) ||
          (cursor >= line && cursor <= line + table.rows.length)
        )
          current = header ?? {line, row: true, column: false};
      }
      return {
        current,
        empty:
          selection.main.empty &&
          selection.ranges.length === 1 &&
          !view.contentDOM.querySelector(
            ':scope > .cm-active:is(.HyperMD-codeblock, .HyperMD-frontmatter, .HyperMD-math)',
          ),
      };
    }
    function apply(action: 'insert' | 'row' | 'column') {
      const state = inspect();
      if (!view || !headers || !enabled() || !state || view.composing)
        return false;
      let line = state.current?.line;
      if (action === 'insert') {
        if (line !== undefined || !state.empty) return false;
        line = insertGrid(view, model);
        if (line === undefined) return false;
        focusFirst = view.state.selection.main.head;
      }
      if (line === undefined) return false;
      if (model) {
        if (action !== 'insert')
          view.dispatch({effects: model.toggle(line, action)});
      } else {
        headers = toggleHeader(
          headers,
          line,
          action === 'insert' ? 'row' : action,
        );
        flush();
      }
      schedule();
      return saved;
    }
    function schedule() {
      if (scheduled) return;
      scheduled = win.requestAnimationFrame(() => {
        scheduled = 0;
        const state = attempt('table editor', inspect);
        if (focusFirst !== undefined) {
          // Wait until Live Preview has mounted the new table, then select
          // its first cell. Never take focus back after a click elsewhere.
          const anchor = focusFirst;
          if (
            !view?.hasFocus ||
            !enabled() ||
            view.state.selection.main.head !== anchor
          )
            focusFirst = undefined;
          else if (state?.current) {
            focusFirst = undefined;
            const editor = view;
            attempt('first cell', () =>
              editor.dispatch({selection: {anchor: anchor - 1}}),
            );
          }
        }
        tools.show(
          state && enabled()
            ? (state.current ?? (state.empty ? 'insert' : undefined))
            : undefined,
        );
      });
    }
    const events = new win.AbortController();
    const options = {capture: true, signal: events.signal};
    doc.addEventListener('focusin', schedule, options);
    doc.addEventListener(
      'compositionstart',
      () => {
        composing = true;
        if (view && headers) composition = {doc: view.state.doc, headers};
      },
      options,
    );
    doc.addEventListener(
      'compositionend',
      () => {
        composing = false;
        if (view && composition && view.state.doc.eq(composition.doc)) {
          headers = composition.headers;
          if (model) view.dispatch(model.seed(headers));
        }
        composition = undefined;
        attempt('commit composed table changes', flush);
        schedule();
      },
      options,
    );
    const observer = new win.MutationObserver(records => {
      if (
        !view ||
        records.some(
          r =>
            r.target === board.wrapperEl ||
            r.target === view?.contentDOM ||
            (r.target as Element).classList?.contains('table-wrapper'),
        )
      )
        schedule();
    });
    observer.observe(doc.documentElement, {subtree: true, childList: true});
    observer.observe(board.wrapperEl, {
      attributes: true,
      attributeFilter: ['class'],
    });
    cleanup.add(() => {
      events.abort();
      observer.disconnect();
      win.cancelAnimationFrame(scheduled);
      if (view) {
        attempt('finish table changes', flush);
        mounted.delete(view.dom);
        clear(view.contentDOM);
      }
    });
    schedule();
    return () => cleanup.dispose();
  }
  return {attach, destroy: () => preview.destroy()};
}
