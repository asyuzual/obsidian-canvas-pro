import type {EditorView} from '@codemirror/view';
import type {Editor, EditorPosition} from 'obsidian';

/** Source offsets use the start of the first selected line as zero. */
interface HighlightSyntax {
  protected: boolean;
  highlighted: boolean;
  markers: Set<number>;
}

function escaped(line: string, at: number) {
  let pos = at;
  while (pos && line[pos - 1] === '\\') pos--;
  return (at - pos) % 2 === 1;
}

// Without the host parser, reject selections inside or across code spans.
// A run of backticks can only be closed by a run of the same length.
function inlineMarkers(line: string, start: number, end: number) {
  const markers = new Set<number>();
  let ticks = 0;
  let opening = 0;
  for (const m of line.matchAll(/`+|={2,}/g)) {
    const at = m.index;
    const value = m[0];
    if (!ticks && escaped(line, at)) continue;
    if (value[0] === '`') {
      if (!ticks) {
        opening = at;
        ticks = value.length;
      } else if (ticks === value.length) {
        if (opening < end && at + ticks > start) return;
        ticks = 0;
      }
    } else if (
      !ticks &&
      value === '==' &&
      !/^\s==\s$/.test(line.slice(at - 1, at + 3))
    ) {
      markers.add(at);
    }
  }
  if (ticks && opening < end) return;
  return markers;
}

/** Only used on an explicit highlight click if the Markdown parser is
 * unavailable. Avoid guessing whether a fenced line is prose. */
function inCodeFence(
  editor: Pick<Editor, 'getLine'>,
  first: number,
  last: number,
) {
  let fence = '';
  for (let i = 0; i <= last; i++) {
    const mark = /^\s*(?:>\s*)*(`{3,}|~{3,})(.*)$/.exec(editor.getLine(i));
    if (!mark) continue;
    if (i >= first) return true;
    if (!fence) fence = mark[1];
    else if (mark[1].startsWith(fence) && !mark[2].trim()) fence = '';
  }
  return !!fence;
}

/** A single range edit keeps native undo intact. Only consume delimiters
 * belonging to this exact selection, including when the user selected them. */
export function highlightChange(
  first: string,
  start: number,
  last: string,
  end: number,
  text: string,
  syntax?: HighlightSyntax,
) {
  const trimmed = text.trim();
  if (!trimmed || syntax?.protected) return;
  const before = first.slice(0, start);
  const after = last.slice(end);
  const line = before + text + after;
  const to = start + text.length;
  const markers = syntax?.markers ?? inlineMarkers(line, start, to);
  if (!markers) return;
  const left = text.slice(0, text.indexOf(trimmed));
  const right = text.slice(left.length + trimmed.length);
  const included =
    trimmed.startsWith('==') && trimmed.endsWith('==') && trimmed.length > 4;
  const open = included ? start + left.length : start - 2;
  const close = included ? to - right.length - 2 : to;
  let inside = false;
  for (const at of markers) {
    if (at < start) inside = !inside;
  }
  if (
    markers.has(open) &&
    markers.has(close) &&
    (included ? !inside : inside) &&
    line.startsWith('==', open) &&
    line.startsWith('==', close) &&
    !line.slice(open + 2, close).includes('==') &&
    !escaped(line, open) &&
    !escaped(line, close)
  ) {
    const body = line.slice(open + 2, close);
    // Bare comparison chains can look like a Markdown pair even to the editor.
    if (
      !body.trim() ||
      (/\w/.test(line[open - 1] ?? '') &&
        /\w/.test(line[close + 2] ?? '') &&
        (!syntax || /&&|\|\||[<>!]/.test(body)))
    )
      return;
    return included
      ? {start, end, text: left + body + right}
      : {start: open, end: end + 2, text};
  }
  if (
    inside ||
    syntax?.highlighted ||
    text.includes('==') ||
    // A leading or trailing equals sign fuses with the delimiter into
    // a longer run which the next toggle cannot remove safely.
    trimmed.startsWith('=') ||
    trimmed.endsWith('=') ||
    before.endsWith('=') ||
    after.startsWith('=') ||
    escaped(line, start + left.length) ||
    escaped(line, to - right.length)
  )
    return;
  return {start, end, text: left + '==' + trimmed + '==' + right};
}

// Obsidian's parser adds a token property that upstream CodeMirror omits.
interface MarkdownLanguage {
  tokenClassNodeProp: unknown;
  ensureSyntaxTree(
    state: unknown,
    end: number,
    timeout: number,
  ): {
    iterate(options: {
      from: number;
      to: number;
      enter(
        this: void,
        node: {
          from: number;
          to: number;
          type: {prop(key: unknown): string | undefined};
        },
      ): void;
    }): void;
  } | null;
}
let hostLanguage: MarkdownLanguage | undefined;
export function setHighlightLanguage(
  language: typeof import('@codemirror/language'),
) {
  if ('tokenClassNodeProp' in language) hostLanguage = language;
}

function markdownSyntax(
  state: unknown,
  language: (() => MarkdownLanguage) | undefined,
  from: number,
  to: number,
  lineStart: number,
  lineEnd: number,
) {
  if (!state) return;
  try {
    const lang = language ? language() : hostLanguage;
    if (!lang) return;
    const tree = lang.ensureSyntaxTree(state, lineEnd, 20);
    if (!tree || !lang.tokenClassNodeProp) return;
    const syntax: HighlightSyntax = {
      protected: false,
      highlighted: false,
      markers: new Set(),
    };
    tree.iterate({
      from: lineStart,
      to: lineEnd,
      enter(node) {
        const names = node.type.prop(lang.tokenClassNodeProp)?.split(' ');
        if (!names) return;
        if (names.includes('formatting-highlight') && node.to - node.from === 2)
          syntax.markers.add(node.from - lineStart);
        if (node.from >= to || node.to <= from) return;
        if (names.includes('highlight')) syntax.highlighted = true;
        if (
          names.some(name =>
            [
              'inline-code',
              'hmd-codeblock',
              'math',
              'hmd-frontmatter',
              'hmd-html-begin',
              'url',
            ].includes(name),
          )
        )
          syntax.protected = true;
      },
    });
    return syntax;
  } catch {
    return;
  }
}

type HighlightEditor = Pick<Editor, 'getLine' | 'posToOffset'> & {
  cm?: {state?: unknown};
};

export function editorHighlight(
  editor: HighlightEditor,
  first: EditorPosition,
  last: EditorPosition,
  text: string,
  language?: () => MarkdownLanguage,
) {
  const start = editor.posToOffset(first);
  const stop = editor.posToOffset(last);
  const lastLine = editor.getLine(last.line);
  const syntax = markdownSyntax(
    editor.cm?.state,
    language,
    start,
    stop,
    start - first.ch,
    stop - last.ch + lastLine.length,
  );
  if (!syntax && inCodeFence(editor, first.line, last.line)) return;
  return highlightChange(
    editor.getLine(first.line),
    first.ch,
    lastLine,
    last.ch,
    text,
    syntax,
  );
}

// A native table runs a separate Markdown editor for the active cell.
// Use its offsets: escaped pipes and column padding belong to the outer
// document and are rewritten by Obsidian as part of this transaction.
export function highlightCell(view: EditorView, text: string) {
  const {selection, doc, readOnly} = view.state;
  const {from, to} = selection.main;
  if (
    readOnly ||
    view.composing ||
    selection.ranges.length !== 1 ||
    from === to ||
    doc.sliceString(from, to) !== text
  )
    return false;
  const first = doc.lineAt(from);
  const last = doc.lineAt(to);
  const syntax = markdownSyntax(
    view.state,
    undefined,
    from,
    to,
    first.from,
    last.to,
  );
  const change = highlightChange(
    first.text,
    from - first.from,
    last.text,
    to - last.from,
    text,
    syntax,
  );
  if (!change) return false;
  const start = first.from + change.start;
  view.dispatch({
    changes: {from: start, to: last.from + change.end, insert: change.text},
    selection: {anchor: start + change.text.length},
    userEvent: 'input',
  });
  view.focus();
  return true;
}
