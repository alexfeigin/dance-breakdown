import js from '@eslint/js'
import vue from 'eslint-plugin-vue'
import globals from 'globals'
import tseslint from 'typescript-eslint'

// Correctness only: formatting and style stay with the author and review.
export default tseslint.config(
  { ignores: ['.*/', 'dist/', 'coverage/', '.e2e-dist/', 'playwright-report/', 'test-results/', 'docs/mockup.html'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...vue.configs['flat/essential'],
  {
    files: ['**/*.vue'],
    languageOptions: { parserOptions: { parser: tseslint.parser } },
  },
  {
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: {
      // Short-circuit calls are an accepted idiom here.
      '@typescript-eslint/no-unused-expressions': ['error', { allowShortCircuit: true, allowTernary: true }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      // Route views are named after their route, not as multi-word components.
      'vue/multi-word-component-names': 'off',
      'no-useless-escape': 'off',
      // A component that isn't imported renders as an unknown element, and type checking doesn't notice.
      'vue/no-undef-components': ['error', { ignorePatterns: ['RouterLink', 'RouterView'] }],
    },
  },
  // One way to tell the user something. See "Telling the user something" in CODING_STANDARDS.md.
  {
    files: ['src/**/*.{ts,vue}'],
    ignores: ['src/lib/userFacingError.ts'],
    rules: {
      'no-alert': 'error',
      'no-restricted-syntax': ['error',
        { selector: "BinaryExpression[operator='instanceof'][right.name='UserFacingError']", message: "Use `explain(cause) ?? '…'` from src/lib/userFacingError.ts." },
        { selector: "CallExpression[callee.property.name='showModal']", message: 'Use AppDialog.vue. It keeps messages usable while the dialog is open.' },
      ],
    },
  },
  // One way to talk to Drive. See "Working with Drive" in CODING_STANDARDS.md.
  {
    files: ['src/**/*.{ts,vue}'],
    ignores: ['src/lib/drive/driveClient.ts'],
    rules: {
      'no-restricted-globals': ['error', ...['fetch', 'XMLHttpRequest'].map(name => ({ name, message: 'Requests to Drive go through src/lib/drive/driveClient.ts.' }))],
    },
  },
  {
    files: ['src/**/*.vue'],
    rules: {
      'vue/no-restricted-html-elements': ['error', { element: 'dialog', message: 'Use AppDialog.vue. It keeps messages usable while the dialog is open.' }],
      'vue/no-restricted-static-attribute': ['error',
        { key: 'role', value: 'alert', message: 'Use `tell` from src/composables/messages.ts, or FieldProblem.vue for one field.' },
        { key: 'aria-live', value: 'assertive', message: 'Use `tell` from src/composables/messages.ts.' },
      ],
    },
  },
  {
    files: ['src/components/AppDialog.vue'],
    rules: { 'vue/no-restricted-html-elements': 'off', 'no-restricted-syntax': 'off' },
  },
  // One way to use the open Breakdown. See "The open Breakdown" in CODING_STANDARDS.md.
  {
    files: ['src/views/Breakdown{Editor,Watch,Cut,Print}View.vue', 'src/components/{VideoPanel,HandoutSheet,SegmentCard}.vue'],
    rules: {
      '@typescript-eslint/no-restricted-imports': ['error', {
        paths: [
          { name: 'vue-router', message: 'Use `go` and `address` of the open Breakdown.' },
          { name: '../composables/store', allowImportNames: ['addMove', 'copySegment', 'segmentFromMove', 'state'], message: 'Only for the Move Library and Segments. The rest is in the open Breakdown.' },
        ],
        patterns: [{
          regex: '/(drive\\w*|\\w+Drive|localVideos|localStore|deleting|editLease|(Local|Drive)\\w*\\.vue)$',
          message: 'This screen works wherever a Breakdown is kept. Add what it needs to src/composables/openBreakdown.ts, for LocalView and DriveView.',
        }],
      }],
    },
  },
  // The e2e build has a placeholder client ID: specs without the fixture's fake
  // sign-in would load Google's real script.
  {
    files: ['e2e/**/*.spec.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': ['error', {
        paths: [{ name: '@playwright/test', importNames: ['test', 'expect'], message: 'Import test and expect from ./fixtures, which fakes Google and blocks external requests.' }],
      }],
    },
  },
  // Deliberate exceptions, each checked once: NUL sentinels around URLs, a fallback
  // that reassigns for clarity, and an ideographic space that keeps a toggle's width.
  { files: ['src/lib/breakdown/autocap.ts'], rules: { 'no-control-regex': 'off' } },
  { files: ['src/lib/browser.ts'], rules: { 'no-useless-assignment': 'off' } },
  { files: ['src/views/BreakdownEditorView.vue'], rules: { 'no-irregular-whitespace': 'off' } },
)
