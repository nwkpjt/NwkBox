import js from '@eslint/js'
import ts from 'typescript-eslint'
const restricted = (patterns) => ({ 'no-restricted-imports': ['error', { patterns }] })
export default [
  js.configs.recommended,
  ...ts.configs.recommended,
  {
    files: ['src/**/*.ts', 'src/**/*.tsx'],
    ignores: ['src/main/db/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Literal[value=/^(SELECT |INSERT INTO |DELETE FROM |UPDATE .* SET |CREATE TABLE )/i]',
          message: 'Keep SQL inside main/db',
        },
      ],
    },
  },
  {
    files: ['src/core/**'],
    rules: restricted(['electron', 'react', 'react/*', '**/main/**', '**/renderer/**']),
  },
  {
    files: ['src/renderer/**'],
    rules: restricted(['node:*', 'electron', '**/main/**', '**/preload/**', '**/core/**', '**/workers/**']),
  },
]
