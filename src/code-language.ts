export const codeLanguages = {
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  python: 'Python',
  sql: 'SQL',
  java: 'Java',
  cpp: 'C++',
  c: 'C',
  go: 'Go',
  rust: 'Rust',
  bash: 'Bash',
  json: 'JSON',
  html: 'HTML',
  css: 'CSS',
  text: 'Plain text',
};
export type CodeLanguage = keyof typeof codeLanguages;

// Match syntax rather than isolated words in prose. Lines are left-trimmed
// and strings and comments are masked before these checks.
const signatures: [CodeLanguage, RegExp][] = [
  [
    'python',
    /^(?:(?:async )?def \w+ *\(|(?:if __name__ *==|print *\()|(?:class \w+|for \w+ in .+):|from [\w.]+ import |import [\w.]+(?: as \w+)? *$)/m,
  ],
  [
    'javascript',
    /^(?:(?:export (?:default )?)?(?:async )?function [\w$]+ *\(|(?:await |return )?(?:console\.\w+|require|fetch) *\(|(?:import|export) .+ from \?|module\.exports *=)/m,
  ],
  [
    'typescript',
    /^(?:export )?(?:interface \w+(?:<[^>\n]*>)?(?: extends [^{\n]+)? *\{|type \w+ *=|(?:const|let|var) \w+ *: *\w+|(?:async )?function \w+ *\([^)\n]*\) *: *\w+)|[,(] *\w+ *: *(?:string|number|boolean|unknown|never|void)\b/m,
  ],
  [
    'sql',
    /^(?:select\s+(?:distinct\s+)?(?:\*|[\w.?]+(?:\([^)\n]*\))?)(?:\s+as\s+\w+)?(?:\s*,[^;]{1,500})?\s+from\s+[\w.?]+(?: \w{1,2})?(?=\s*(?:$|;|where\b|order\b|group\b|join\b|limit\b|as\b))|select (?:\d+|\?) *;?$|insert into [\w.]+|update [\w.]+ set |delete from [\w.]+|create table [\w.]+)/im,
  ],
  [
    'java',
    /^(?:public (?:final )?class \w+|(?:public )?static void main *\(|import java\.\w+\.|System\.out\.print\w* *\()/m,
  ],
  [
    'cpp',
    /^(?:# *include *<(?:iostream|vector|algorithm|string|map|bits\/stdc\+\+\.h)>|using namespace std\b)|\bstd::\w+/m,
  ],
  ['c', /^(?:# *include *<\w+\.h>|int main *\(|printf *\()/m],
  ['go', /^(?:package main$|func (?:\([^)\n]*\) )?\w+ *\(|fmt\.Print\w* *\()/m],
  [
    'rust',
    /^(?:(?:pub )?(?:async )?fn \w+ *\(|use \w+::|let mut \w+|println! *\()/m,
  ],
  [
    'bash',
    /^(?:export \w+=|echo [?$]|set -[euxo]|(?:npm|pnpm|yarn) (?:run|install|add)\b|git (?:status|clone|checkout|commit|pull|push)\b|curl (?:-|https?:)|for \w+ in .+; do\b)/m,
  ],
  [
    'html',
    /^(?:<!doctype html|<html\b|<([a-z][\w-]{0,63})(?:\s[^>]*)?>[\s\S]*<\/\1>|<(?:input|img|hr|br)\b[^>]*>)/i,
  ],
  ['css', /^(?:[.#][\w-][^{\n]*|[\w-]+ *|:root *)\{\s*[\w-]+ *:/m],
];

const comments = /\/\*[\s\S]*?(?:\*\/|$)|\/\/.*|<!--[\s\S]*?(?:-->|$)/;
const quoted =
  /"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\[\s\S]|[^"\\\r\n])*"?|'(?:\\[\s\S]|[^'\\\r\n])*'?|\x60(?:\\[\s\S]|[^\x60\\])*\x60?/;
const mask = new RegExp('(' + comments.source + ')|' + quoted.source, 'g');
export const MAX_CODE = 32768;

export function detectCode(source: string): CodeLanguage {
  if (source.length > MAX_CODE) return 'text';
  const raw = source.trim();
  if (!raw) return 'text';
  if (/^#!.*\b(?:ba|z)?sh\b/.test(raw)) return 'bash';
  if (/^#!.*\bpython\d*\b/.test(raw)) return 'python';
  if (/^#!.*\bnode\b/.test(raw)) return 'javascript';
  if (raw[0] === '{' || raw[0] === '[') {
    try {
      JSON.parse(raw);
      return 'json';
    } catch {
      // An array or a brace can also open another language's code block.
    }
  }
  const code = raw
    .replace(mask, (_, comment) => (comment ? ' ' : '?'))
    .replace(/[ \t]+/g, ' ')
    .replace(/^ | $/gm, '')
    .replace(/^(?:--|#(?! *include\b|[\w-]+ *\{)).*/gm, '')
    .replace(/[\r\n]+/g, '\n')
    .trim();
  const matches = signatures.filter(([, pattern]) => pattern.test(code));
  // TypeScript includes JS syntax and C++ often includes C headers.
  const languages = new Set(matches.map(([name]) => name));
  // A declaration on its own is common in JS snippets, but also legal in
  // Go and Rust. Do not let it override a specific language signature.
  if (
    !languages.has('go') &&
    !languages.has('rust') &&
    /^(?:export )?(?:const|var|let) [\w$]+ *=/m.test(code)
  )
    languages.add('javascript');
  if (languages.has('typescript')) languages.delete('javascript');
  if (languages.has('cpp')) languages.delete('c');
  return languages.size === 1 ? [...languages][0] : 'text';
}

const js =
  'async await break case catch class const continue default delete do else export extends false finally for from function if import in instanceof let new null of return static switch this throw true try typeof undefined var while yield';
const c =
  'auto break case char const continue default do double else enum extern float for if include int long return short signed sizeof static struct switch typedef union unsigned void while';
const keywords: Record<CodeLanguage, string> = {
  javascript: js,
  typescript:
    js +
    ' abstract as boolean declare enum implements interface keyof never number private protected public readonly string type unknown void',
  python:
    'and as assert async await break class continue def del elif else except False finally for from if import in is lambda None not or pass raise return True try while with yield',
  sql: 'all alter and as asc by case count create database delete desc distinct drop else end from group having in index inner insert into is join left like limit not null offset on or order outer right select set table then union update values when where with',
  c,
  cpp:
    c +
    ' bool catch class constexpr delete false namespace new private protected public template this throw true try typename using virtual',
  java:
    c +
    ' boolean catch class extends false final finally implements import instanceof interface new null package private protected public super this throw throws true try',
  go: 'break case chan const continue default defer else false for func go if import interface map nil package range return select struct switch true type var',
  rust: 'as async await break const continue else enum false fn for if impl in let loop match mod move mut pub ref return self static struct trait true type use where while',
  bash: 'case do done echo elif else esac export fi for function if in local set then until while',
  json: 'true false null',
  css: '',
  html: '',
  text: '',
};
const builtins = new Set(
  'Array Boolean Date Error JSON Math Map Number Object Promise Set String console document fetch window dict float int len list print range str tuple self System std fmt'.split(
    ' ',
  ),
);
const cComments = /\/\*[\s\S]*?(?:\*\/|$)|\/\/.*/;
const commentSyntax: Partial<Record<CodeLanguage, RegExp>> = {
  python: /#.*/,
  bash: /#.*/,
  sql: /--.*|\/\*[\s\S]*?(?:\*\/|$)/,
  html: /<!--[\s\S]*?(?:-->|$)/,
  css: /\/\*[\s\S]*?(?:\*\/|$)/,
  json: /(?!)/,
};
const atom =
  /0x[\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[a-zA-Z_$][\w$]*|=>|===?|!==?|\+\+|--|&&|\|\||[=+*<>!%&|^~?:/-]/;

interface Token {
  from: number;
  to: number;
  kind:
    | 'keyword'
    | 'string'
    | 'number'
    | 'comment'
    | 'function'
    | 'operator'
    | 'builtin'
    | 'property';
}

/** Lexical colour only. Preserve UTF-16 offsets and never generate HTML.
 * All matches consume text in source order, even across multiple lines. */
export function tokenizeCode(source: string, lang: CodeLanguage): Token[] {
  if (lang === 'text' || source.length > MAX_CODE) return [];
  const tokens: Token[] = [];
  const keyword = new Set(keywords[lang].split(' '));
  const comment = commentSyntax[lang] ?? cComments;
  const words = lang === 'css' ? '[a-zA-Z_-][\\w-]*|' : '';
  const pattern = new RegExp(
    '(' +
      comment.source +
      ')|(' +
      quoted.source +
      ')|(?:' +
      words +
      atom.source +
      ')',
    'g',
  );
  for (const match of source.matchAll(pattern)) {
    const value = match[0];
    const from = match.index!;
    const to = from + value.length;
    let kind: Token['kind'];
    if (match[1]) kind = 'comment';
    else if (match[2])
      kind =
        lang === 'json' && /^\s*:/.test(source.slice(to))
          ? 'property'
          : 'string';
    else if (/^\d/.test(value)) kind = 'number';
    else if (keyword.has(lang === 'sql' ? value.toLowerCase() : value))
      kind = 'keyword';
    else if (
      lang === 'html' &&
      (source[from - 1] === '<' || source.slice(from - 2, from) === '</')
    )
      kind = 'keyword';
    else if (
      (lang === 'html' && source[to] === '=') ||
      (lang === 'css' && source[to] === ':')
    )
      kind = 'property';
    else if (builtins.has(value)) kind = 'builtin';
    else if (source[to] === '(' && /^\w/.test(value)) kind = 'function';
    else if (source[from - 1] === '.' && /^\w/.test(value)) kind = 'property';
    else if (/^[=+*<>!%&|^~?:/-]/.test(value)) kind = 'operator';
    else continue;
    // Bound DOM spans even for dense, minified or punctuation-only input.
    if (tokens.length >= 4096) return [];
    tokens.push({from, to, kind});
  }
  return tokens;
}
