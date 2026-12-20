import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {
  codeLanguages,
  detectCode,
  tokenizeCode,
  type CodeLanguage,
} from './code-language';
import {check} from './property';

const snippets: Record<CodeLanguage, string> = {
  javascript:
    'async function load(url) {\n  const res = await fetch(url)\n  return res.json()\n}',
  typescript:
    'export interface User {name: string}\nconst user: User = {name: "李"}\nconsole.log(user)',
  python: 'async def load(url):\n    return await read(url)',
  sql: 'select name, count(*) AS total\nFROM cards WHERE id > 3 group by name;',
  java: 'public class Test { public static void main(String[] a) { System.out.println("Hello"); } }',
  cpp: '#include <iostream>\nint main() { std::cout << "hello"; }',
  c: '#include <stdio.h>\nint main(void) { printf("hello"); return 0; }',
  go: 'package main\nimport "fmt"\nfunc main() { fmt.Println(12) }',
  rust: 'fn main() {\n    let mut x = 3;\n    println!("{}", x);\n}',
  bash: '#!/usr/bin/env bash\nset -eu\necho "$HOME"',
  json: '{"message":"Hello!","list":[false,1.234e-5]}',
  html: '<section id="a">Hello, 世界</section>',
  css: '.menu-item:hover {\n background-color: red;\n}',
  text: '这是普通的旁批。',
};

void test('common snippets tolerate leading spaces and CRLF', () => {
  for (const [expected, source] of Object.entries(snippets)) {
    const code = '   ' + source.replace(/\n/g, '\r\n  ') + '\r\n';
    const lang = detectCode(code);
    assert.equal(lang, expected, source);
    assert.equal(tokenizeCode(code, lang).length > 0, expected !== 'text');
  }
});

void test('leave ambiguous, mixed or excessive inputs alone', () => {
  for (const source of [
    '',
    '中文里描述了 function、let 和 const。',
    'Please select one from the following examples.',
    'for each card do\n  show title\nend',
    'IF found THEN print x ELSE next',
    'x = 2',
    'load(data)',
    '# const foo = 1',
    '/*\nprint("hi")\n*/',
    '// console.log(1)',
    '"SELECT * FROM cards;"',
    'echo',
    'echo chamber',
    'SELECT * FROM cards;\nprint("hi")',
    'console.log("test");\ndef f(): pass',
    'const a = 2;\n'.repeat(3500),
  ])
    assert.equal(detectCode(source), 'text', source.slice(0, 70));
  assert.deepEqual(tokenizeCode('x=1;'.repeat(10000), 'javascript'), []);
  assert.deepEqual(tokenizeCode('x=1;'.repeat(2200), 'javascript'), []);
});

void test('ignore language signatures inside literals, including escaped quotes', () => {
  assert.equal(
    detectCode('const query = "SELECT * FROM cards;"'),
    'javascript',
  );
  assert.equal(detectCode('print("console.log(\\"test\\")")'), 'python');
  assert.equal(
    detectCode('sql = """\nSELECT * FROM cards;\n"""\nprint(sql)'),
    'python',
  );
  assert.equal(detectCode('function foo(x: string) {return x}'), 'typescript');
  assert.equal(detectCode('SELECT * FROM tasks; -- test'), 'sql');
  assert.equal(detectCode('from pathlib import Path'), 'python');
  assert.equal(detectCode('echo "$HOME"'), 'bash');
  assert.equal(detectCode('<!-- note -->\n<p>📝</p>'), 'html');
  assert.equal(
    detectCode('SELECT id,\nname FROM users u WHERE u.id = 3;'),
    'sql',
  );
  assert.equal(detectCode('let f = a => a * 2;'), 'javascript');
  assert.equal(detectCode('fn main() {\nlet n = 1;\n}'), 'rust');
  assert.equal(detectCode('package main\nconst size = 42'), 'go');
});

function tokens(source: string, lang: CodeLanguage) {
  return tokenizeCode(source, lang).map(({from, to, kind}) => [
    source.slice(from, to),
    kind,
  ]);
}
void test('lexical ranges keep comments, quoted strings and UTF-16 characters intact', () => {
  assert.deepEqual(
    tokens('const s="🪶 //hi";/* x\ny */\nfn(1.2e-3)', 'javascript'),
    [
      ['const', 'keyword'],
      ['=', 'operator'],
      ['"🪶 //hi"', 'string'],
      ['/* x\ny */', 'comment'],
      ['fn', 'function'],
      ['1.2e-3', 'number'],
    ],
  );
  assert.deepEqual(tokens('print("# hi") # 测试', 'python'), [
    ['print', 'builtin'],
    ['"# hi"', 'string'],
    ['# 测试', 'comment'],
  ]);
  assert.deepEqual(tokens('{"x" : "hi"}', 'json'), [
    ['"x"', 'property'],
    [':', 'operator'],
    ['"hi"', 'string'],
  ]);
  assert.deepEqual(tokens('background-color: red;', 'css'), [
    ['background-color', 'property'],
    [':', 'operator'],
  ]);
});

void test('offsets always form ordered, nonoverlapping, nonempty spans', () =>
  check(
    fc.property(
      fc.constantFrom(...(Object.keys(codeLanguages) as CodeLanguage[])),
      fc.array(
        fc.oneof(
          fc.string({unit: 'grapheme'}),
          fc.constantFrom(
            '/*',
            '*/',
            '"""',
            '"',
            '@#',
            '\\',
            '\n',
            '=',
            'class',
            '33',
            'SELECT ',
          ),
        ),
      ),
      (lang, parts) => {
        const source = parts.join('');
        let previous = 0;
        for (const {from, to} of tokenizeCode(source, lang)) {
          assert.ok(previous <= from && from < to && to <= source.length);
          previous = to;
        }
      },
    ),
  ));

void test('spaces and line endings never change detection of the supported examples', () =>
  check(
    fc.property(
      fc.constantFrom(...Object.entries(snippets)),
      fc.nat(12),
      fc.constantFrom('\n', '\r\n'),
      ([language, source], n, eol) => {
        const text =
          source
            .split('\n')
            .map(line => ' '.repeat(n) + line)
            .join(eol) + eol;
        assert.equal(detectCode(text), language);
      },
    ),
  ));
