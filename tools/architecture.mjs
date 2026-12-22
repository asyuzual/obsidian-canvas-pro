// Report runtime imports using the same TypeScript loader as the plugin.
// npm run build is unaffected. Run from the repository root with Node.js.
import process from 'node:process';
import esbuild from 'esbuild';

const {metafile} = await esbuild.build({
  entryPoints: ['src/main.ts'],
  bundle: true,
  packages: 'external',
  write: false,
  metafile: true,
});
const files = Object.keys(metafile.inputs).filter(path =>
  path.startsWith('src/'),
);
const graph = new Map(files.map(file => [file, new Set()]));
const parents = new Map(files.map(file => [file, new Set()]));
for (const [file, edges] of graph) {
  for (const {path} of metafile.inputs[file].imports) {
    if (!graph.has(path)) continue;
    edges.add(path);
    parents.get(path).add(file);
  }
}
const short = path => path.slice(4, -3);
const visited = new Set();
const stack = new Set();
const cycles = [];
function visit(file) {
  if (stack.has(file)) {
    const path = Array.from(stack);
    cycles.push([...path.slice(path.indexOf(file)), file].map(short));
    return;
  }
  if (visited.has(file)) return;
  visited.add(file);
  stack.add(file);
  for (const dep of graph.get(file)) visit(dep);
  stack.delete(file);
}
for (const file of files) visit(file);
function leaders(map) {
  return Array.from(map, ([file, refs]) => [short(file), refs.size])
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10);
}
const edges = Array.from(graph.values()).reduce((n, refs) => n + refs.size, 0);
const report = {
  files: files.length,
  edges,
  cycles,
  mostImports: leaders(graph),
  mostImported: leaders(parents),
};
// Keep host adapters and the transfer logic independent of the UI.
// Features in a peer group must also remain independent through helpers.
function checkBoundaries() {
  const errors = cycles.map(path => 'Cycle: ' + path.join(' -> '));
  const owners = new Map([
    ['view-sync', []],
    ['line-pins', []],
    ['lifecycle', []],
    ['session-sync', ['src/lifecycle.ts']],
    ['drawing-host', ['src/canvas-method.ts']],
    ['card-editors', ['src/lifecycle.ts']],
    ['canvas-method', ['src/lifecycle.ts']],
    [
      'nested-transfer',
      [
        'src/nested-board.ts',
        'src/nested-data.ts',
        'src/nested-extract.ts',
        'src/child-transfer.ts',
        'src/parent-history.ts',
      ],
    ],
  ]);
  for (const [name, allowed] of owners) {
    const file = 'src/' + name + '.ts';
    if (!graph.has(file)) throw Error('Missing module ' + name);
    for (const {path} of metafile.inputs[file].imports) {
      if (!allowed.includes(path)) errors.push(name + ' imports ' + path);
    }
  }
  for (const peers of [
    new Set(['reading-size', 'card-tables', 'text-selection']),
    new Set(['canvas-import', 'ink-store']),
    new Set(['canvas-lines', 'canvas-ink']),
  ]) {
    for (const name of peers) {
      const seen = new Set();
      function check(file, path) {
        if (seen.has(file)) return;
        seen.add(file);
        for (const child of graph.get(file)) {
          const next = [...path, short(child)];
          if (peers.has(short(child)))
            errors.push('Feature coupling: ' + next.join(' -> '));
          else check(child, next);
        }
      }
      const file = 'src/' + name + '.ts';
      if (!graph.has(file)) throw Error('Missing module ' + name);
      check(file, [name]);
    }
  }
  if (errors.length) throw Error(errors.join('\n'));
}

const queries = process.argv.slice(2);
if (queries.includes('--check')) {
  checkBoundaries();
  process.stdout.write('Architecture checks passed\n');
  process.exit(0);
}
for (const name of queries.includes('--all') ? files.map(short) : queries) {
  const file = 'src/' + name + '.ts';
  if (!graph.has(file)) throw Error('Unknown runtime module ' + name);
  report[name] = {
    imports: Array.from(graph.get(file), short),
    importedBy: Array.from(parents.get(file), short),
  };
}
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
