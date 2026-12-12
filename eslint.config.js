module.exports = [
  {ignores: require('./eslint.ignores.js')},
  ...require('gts'),
  {
    files: ['src/**/*.ts', 'tools/*.mjs', 'esbuild.config.mjs'],
    rules: {
      'one-var': ['error', 'never'],
      'no-var': 'error',
      'prefer-const': 'error',
    },
  },
  {
    files: ['src/**/*.ts'],
    rules: {'@typescript-eslint/no-explicit-any': 'error'},
  },
  {
    files: ['src/**/*.ts'],
    ignores: ['src/main.ts'], // Obsidian loads the default plugin class.
    rules: {
      'no-restricted-syntax': ['error', 'ExportDefaultDeclaration'],
    },
  },
];
