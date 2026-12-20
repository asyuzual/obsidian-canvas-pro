import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {EditorState, type TransactionSpec} from '@codemirror/state';
import type {EditorView} from '@codemirror/view';
import {editorHighlight, highlightChange, highlightCell} from './highlight';
import {check} from './property';

void test('ordinary text highlights restore the exact original selection and surrounding text', () =>
  check(
    fc.property(
      fc
        .string({unit: 'grapheme'})
        .filter(s => s.trim().length > 0 && !/[=\r\n`\\]/u.test(s)),
      fc.nat({max: 5}),
      fc.nat({max: 5}),
      (phrase, a, b) => {
        const word = phrase.trim();
        const left = '段首：' + ' '.repeat(a);
        const right = ' '.repeat(b) + '。';
        const input = left + word + right;
        const out = highlightChange(
          input,
          3,
          input,
          input.length - 1,
          input.slice(3, -1),
        )!;
        const marked =
          input.slice(0, out.start) + out.text + input.slice(out.end);
        assert.equal(marked, left + '==' + word + '==' + right);
        for (const padding of [0, 2]) {
          const from = left.length + padding;
          const to = marked.length - right.length - padding;
          const restore = highlightChange(
            marked,
            from,
            marked,
            to,
            marked.slice(from, to),
          )!;
          assert.equal(
            marked.slice(0, restore.start) +
              restore.text +
              marked.slice(restore.end),
            input,
          );
        }
      },
    ),
  ));

void test('avoids overwriting partial highlights and empty selections', () => {
  assert.equal(highlightChange('==word==', 3, '==word==', 5, 'or'), undefined);
  assert.equal(
    highlightChange('x==word==', 0, 'x==word==', 5, 'x==wo'),
    undefined,
  );
  assert.equal(highlightChange('  ', 0, '  ', 2, '  '), undefined);
  const gap = '==A== and ==B==';
  assert.equal(highlightChange(gap, 5, gap, 10, ' and '), undefined);
});

void test('crossing the end of one highlight and the start of another never merges them', () =>
  check(
    fc.property(
      fc.array(fc.constantFrom('a', '文', ' ', '🔍', '。'), {maxLength: 30}),
      pieces => {
        const gap = pieces.join('');
        const left = '==first';
        const right = 'second==';
        const line = left + '==' + gap + '==' + right;
        const start = left.length;
        const end = line.length - right.length;
        for (const offset of [0, 1, 2]) {
          const from = start + offset;
          const to = end - offset;
          assert.equal(
            highlightChange(line, from, line, to, line.slice(from, to)),
            undefined,
          );
        }
      },
    ),
  ));

function toggle(line: string, text: string) {
  const from = line.indexOf(text);
  assert.ok(from >= 0);
  const change = highlightChange(line, from, line, from + text.length, text);
  return (
    change && line.slice(0, change.start) + change.text + line.slice(change.end)
  );
}

void test('code, comparison operators and escaped markers are not highlight delimiters', () => {
  for (const [line, selected] of [
    ['`if (a==b && c==d)`', 'b && c'],
    ['if (a==b && c==d)', 'b && c'],
    ['`a==b` 和 `c==d`', 'b` 和 `c'],
    ['``example `==word==` code``', 'word'],
    ['before `code` after', 'before `code` after'],
    ['\\==word\\==', 'word'],
    ['\\==word\\==', '==word\\=='],
    ['\\==word==', 'word'],
    ['x ===word=== y', 'word'],
    ['word\\', 'word\\'],
  ])
    assert.equal(toggle(line, selected), undefined, line);
});

void test('ignore operators in inline code when toggling normal text on the same line', () => {
  const line = '`x == y` 表示相等';
  const marked = '`x == y` 表示==相等==';
  assert.equal(toggle(line, '相等'), marked);
  assert.equal(toggle(marked, '相等'), line);
  assert.equal(toggle(marked, '==相等=='), line);
  assert.equal(toggle('word `a==b`', 'word'), '==word== `a==b`');
  assert.equal(toggle('\\== word', 'word'), '\\== ==word==');
});

function select(
  lines: string[],
  line: number,
  text: string,
  language?: Parameters<typeof editorHighlight>[4],
) {
  const first = {line, ch: lines[line].indexOf(text.split('\n')[0])};
  const editor = {
    getLine: (i: number) => lines[i],
    posToOffset: (pos: typeof first) =>
      lines.slice(0, pos.line).reduce((size, s) => size + s.length + 1, 0) +
      pos.ch,
    cm: {state: {}},
  };
  const parts = text.split('\n');
  const last = {
    line: line + parts.length - 1,
    ch:
      parts.length === 1
        ? first.ch + text.length
        : parts[parts.length - 1].length,
  };
  return editorHighlight(editor, first, last, text, language);
}

void test('fallback shields long fences, quotes and runs spanning a fence', () => {
  const unavailable = () => {
    throw new Error('no language module');
  };
  for (const fence of ['````', '~~~', '> ```']) {
    const lines = ['before', fence + 'ts', 'a==x==b', fence, 'after'];
    assert.equal(select(lines, 2, 'x', unavailable), undefined);
    assert.equal(select(lines, 0, lines.join('\n'), unavailable), undefined);
    assert.deepEqual(select(lines, 4, 'after', unavailable), {
      start: 0,
      end: 5,
      text: '==after==',
    });
  }
});

void test('editor Markdown tokens protect syntax and confirm real marker boundaries', () => {
  const lines = ['note', 'a==word==b'];
  function language(
    name: string,
    markers: boolean,
  ): NonNullable<Parameters<typeof editorHighlight>[4]> {
    return () => ({
      tokenClassNodeProp: {},
      ensureSyntaxTree: () => ({
        iterate({enter}) {
          const emit = (from: number, to: number, kind: string) =>
            enter({from, to, type: {prop: () => kind}});
          if (markers) emit(6, 8, 'formatting formatting-highlight');
          emit(8, 12, name);
          if (markers)
            emit(12, 14, 'formatting-highlight formatting-highlight-end');
        },
      }),
    });
  }
  for (const kind of ['hmd-codeblock', 'inline-code', 'math', 'url']) {
    assert.equal(select(lines, 1, 'word', language(kind, true)), undefined);
    assert.equal(
      select(['note', 'a  word  b'], 1, 'word', language(kind, false)),
      undefined,
    );
  }
  assert.equal(
    select(lines, 1, 'word', language('highlight', false)),
    undefined,
  );
  assert.deepEqual(select(lines, 1, 'word', language('highlight', true)), {
    start: 1,
    end: 9,
    text: 'word',
  });
});

void test('a native table cell toggles text reversibly or rejects unsafe delimiters', () =>
  check(
    fc.property(
      fc.array(fc.constantFrom('文', 'a', '🌻', ' ', '=', '*', '1'), {
        maxLength: 36,
      }),
      fc.boolean(),
      (chars, backwards) => {
        const word = chars.join('').trim();
        const prefix = 'A | ';
        const suffix = ' | `code`';
        const doc = prefix + word + suffix;
        const from = prefix.length;
        const to = from + word.length;
        const cell = {
          state: EditorState.create({
            doc,
            selection: backwards
              ? {anchor: to, head: from}
              : {anchor: from, head: to},
          }),
          dispatch(spec: TransactionSpec) {
            this.state = this.state.update(spec).state;
          },
          focus() {},
        };
        const view = cell as unknown as EditorView;
        assert.equal(highlightCell(view, word + '!'), false);
        if (
          !word ||
          word.startsWith('=') ||
          word.endsWith('=') ||
          word.includes('==')
        ) {
          if (!word.startsWith('==') || !word.endsWith('=='))
            assert.equal(highlightCell(view, word), false);
        } else {
          assert.equal(highlightCell(view, word), true);
          assert.equal(
            cell.state.doc.toString(),
            prefix + '==' + word + '==' + suffix,
          );
          cell.dispatch({selection: {anchor: from + 2, head: to + 2}});
          assert.equal(highlightCell(view, word), true);
        }
        const code = doc.lastIndexOf('code');
        cell.dispatch({selection: {anchor: code, head: code + 4}});
        assert.equal(highlightCell(view, 'code'), false);
        assert.equal(cell.state.doc.toString(), doc);
      },
    ),
  ));

void test('highlight toggles leave inline equality operators intact across fence widths', () =>
  check(
    fc.property(
      fc.integer({min: 1, max: 12}),
      fc.nat(),
      fc.nat(),
      (ticks, a, b) => {
        const fence = String.fromCharCode(96).repeat(ticks);
        const code = fence + 'x' + a + ' == y' + b + fence;
        const line = code + ' 表示相等';
        assert.equal(toggle(line, 'x' + a), undefined);
        assert.equal(toggle(line, '相等'), code + ' 表示==相等==');
        assert.equal(toggle(code + ' 表示==相等==', '相等'), line);
      },
    ),
  ));
