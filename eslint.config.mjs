import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['dist/**', 'out/**', 'node_modules/**', '*.vsix', 'docs/images/**', 'docs/assets/marked.umd.js', '_site/**', 'examples/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-unused-expressions': 'off',
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-control-regex': 'off',
    },
  },
  {
    files: ['webview/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: { globals: globals.browser },
    rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'warn' },
  },
  { files: ['**/*.mjs', 'esbuild.mjs', 'test/**/*.mjs', 'scripts/**/*.mjs'], languageOptions: { globals: globals.node } },
  {
    files: ['docs/docs/viewer.js', 'docs/assets/landing.js'],
    languageOptions: { globals: { ...globals.browser, marked: 'readonly', mermaid: 'readonly' } },
  },
  { files: ['test/webview/**'], languageOptions: { globals: { ...globals.node, ...globals.browser } } },
);
