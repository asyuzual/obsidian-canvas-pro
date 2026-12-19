import gts from 'gts';
import ignores from './eslint.ignores.js';

export default [
  {ignores},
  ...gts,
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
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-require-imports': 'error',
    },
  },
  {
    files: ['src/**/*.ts'],
    ignores: ['src/main.ts'], // Obsidian loads the default plugin class.
    rules: {
      'no-restricted-syntax': ['error', 'ExportDefaultDeclaration'],
    },
  },
];
