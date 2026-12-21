import process from 'node:process';
import {copyFile, mkdir, readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import esbuild from 'esbuild';

const mode = process.argv[2];

// The pinned library also installs four legacy Date helpers. The scheduler
// itself doesn't need them. Avoid changing Date for Obsidian or other plugins.
const isolatedScheduler = {
  name: 'isolated-scheduler',
  setup(build) {
    const filter = /[/\\]ts-fsrs[/\\]dist[/\\]index\.mjs$/;
    build.onLoad({filter}, async ({path}) => {
      const code = await readFile(path, 'utf8');
      const contents = code.replace(
        /^Date\.prototype\.(scheduler|diff|format|dueFormat) = function\([^)]*\) \{[^}]*\};/gm,
        '',
      );
      if (contents.includes('Date.prototype')) {
        throw new Error('Check ts-fsrs Date extensions before bundling');
      }
      return {contents, loader: 'js'};
    });
  },
};

if (mode === 'test') {
  const result = await esbuild.build({
    metafile: true,
    entryPoints: ['src/*.test.ts'],
    target: 'node20',
    packages: 'external',
    bundle: true,
    platform: 'node',
    format: 'esm',
    outdir: 'test-dist',
    outExtension: {'.js': '.mjs'},
    logLevel: 'info',
  });
  const files = Object.keys(result.metafile.outputs).filter(file =>
    file.endsWith('.test.mjs'),
  );
  if (!files.length) throw new Error('No test bundles');
  process.exitCode =
    spawnSync(process.execPath, ['--test', ...files], {stdio: 'inherit'})
      .status ?? 1;
} else {
  const release = mode === 'production';
  const personal = mode === 'personal';
  const prod = release || personal;
  const notices = await Promise.all(
    ['ts-fsrs', '@excalidraw/sloppy', '@excalidraw/math'].map(async name => {
      const text = await readFile('node_modules/' + name + '/LICENSE', 'utf8');
      return '/*! ' + name + '\n' + text + ' */';
    }),
  );
  const ctx = await esbuild.context({
    entryPoints: ['src/main.ts'],
    bundle: true,
    external: [
      'obsidian',
      'electron',
      'node:crypto',
      '@codemirror/*',
      '@lezer/*',
    ],
    plugins: [isolatedScheduler],
    banner: {js: notices.join('\n')},
    format: 'cjs',
    target: 'es2020',
    // Obsidian loads its external editor modules through the plugin's
    // CommonJS loader. Keep dynamic imports lazy and use that same loader.
    supported: {'dynamic-import': false},
    logLevel: 'info',
    sourcemap: prod ? false : 'inline',
    treeShaking: true,
    minify: prod,
    charset: 'utf8',
    define: {BILINGUAL_RELEASE: String(release)},
    outfile: personal ? 'dist/personal/main.js' : 'main.js',
  });
  if (prod) {
    await ctx.rebuild();
    await ctx.dispose();
    const directory = personal ? 'dist/personal' : 'dist';
    await mkdir(directory, {recursive: true});
    if (release) await copyFile('main.js', 'dist/main.js');
    for (const file of ['manifest.json', 'styles.css']) {
      await copyFile(file, directory + '/' + file);
    }
  } else {
    await ctx.watch();
  }
}
