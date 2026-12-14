import js from '@eslint/js'
import ts from 'typescript-eslint'
export default ts.config(
  { ignores: ['node_modules/**', 'out/**', 'release/**', 'test-results/**', 'playwright-report/**', '.claude/**', '.agents/**', '.impeccable/**', 'site-dist/**'] },
  js.configs.recommended,
  ...ts.configs.recommended,
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: { AbortSignal: 'readonly', Buffer: 'readonly', URL: 'readonly', console: 'readonly', fetch: 'readonly', process: 'readonly' } }
  },
  {
    files: ['site/**/*.js'],
    languageOptions: { globals: { HTMLDetailsElement: 'readonly', document: 'readonly', location: 'readonly', navigator: 'readonly', window: 'readonly' } }
  },
  { rules: { '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }] } }
)
