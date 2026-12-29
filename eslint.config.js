import js from '@eslint/js'
import vue from 'eslint-plugin-vue'
import globals from 'globals'
import tseslint from 'typescript-eslint'

/** What only one file may do. The others get the message. */
const oneHome = [
  { home: 'src/lib/userFacingError.ts', selector: "BinaryExpression[operator='instanceof'][right.name='UserFacingError']", message: "Use `explain(cause) ?? '…'` from src/lib/userFacingError.ts." },
  { home: 'src/components/AppDialog.vue', selector: "CallExpression[callee.property.name='showModal']", message: 'Use AppDialog.vue. It keeps messages usable while the dialog is open.' },
  { home: 'src/lib/clone.ts', selector: "CallExpression[callee.object.name='JSON'][callee.property.name='parse'] > CallExpression[callee.object.name='JSON'][callee.property.name='stringify']", message: 'Use `clone` from src/lib/clone.ts.' },
  { home: 'src/lib/clone.ts', selector: "CallExpression[callee.name='structuredClone']", message: 'Use `clone` from src/lib/clone.ts. This one refuses what Vue made reactive.' },
  { home: 'src/lib/signals.ts', selector: "MemberExpression[object.name='AbortSignal'][property.name='any']", message: 'Use `untilAny` or `newestOnly` from src/lib/signals.ts.' },
]
const restrictedSyntax = file => ['error', ...oneHome.filter(({ home }) => home !== file).map(({ selector, message }) => ({ selector, message }))]
const findingElements = ['querySelector', 'querySelectorAll', 'getElementById'].map(property => ({ property, message: 'Use `useTemplateRef`, or `defineExpose` in the component that has the element.' }))

// Mostly correctness, and one way to do a thing. Formatting stays with the author and review.
export default tseslint.config(
  { ignores: ['.*/', 'dist/', 'coverage/', '.e2e-dist/', 'playwright-report/', 'test-results/'] },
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
  // Vue's own way, chosen one by one. See "Vue" in CODING_STANDARDS.md.
  {
    files: ['src/**/*.vue'],
    rules: {
      'vue/component-api-style': ['error', ['script-setup']],
      'vue/block-lang': ['error', { script: { lang: 'ts' } }],
      'vue/define-macros-order': ['error', { order: ['defineProps', 'defineModel', 'defineEmits'] }],
      'vue/define-props-declaration': 'error',
      'vue/define-emits-declaration': 'error',
      'vue/require-typed-ref': 'error',
      'vue/prefer-use-template-ref': 'error',
      // What a component declares is what it uses, and the other way around.
      'vue/require-explicit-emits': 'error',
      'vue/no-unused-emit-declarations': 'error',
      'vue/no-unused-properties': 'error',
      'vue/no-unused-refs': 'error',
      'vue/no-template-shadow': 'error',
    },
  },
  // One way to tell the user something. See "Telling the user something" in CODING_STANDARDS.md.
  { files: ['src/**/*.{ts,vue}'], rules: { 'no-alert': 'error' } },
  // One home for what is easy to write again. A file's own home is left out for it.
  {
    files: ['src/**/*.{ts,vue}'],
    rules: { 'no-restricted-syntax': restrictedSyntax(), 'no-restricted-properties': ['error', ...findingElements] },
  },
  ...[...new Set(oneHome.map(({ home }) => home))].map(home => ({ files: [home], rules: { 'no-restricted-syntax': restrictedSyntax(home) } })),
  // Fakes copy like the browser does.
  { files: ['src/**/__tests__/**'], rules: { 'no-restricted-syntax': restrictedSyntax('src/lib/clone.ts') } },
  // The library works without the app's state or screens.
  {
    files: ['src/lib/**/*.ts'],
    ignores: ['**/__tests__/**'],
    rules: {
      '@typescript-eslint/no-restricted-imports': ['error', {
        patterns: [{ regex: '/(composables|components|views)/|^@vueuse/', message: 'src/lib has no state of the app and no lifetime of a component. Pass in what it needs, or move this to src/composables.' }],
      }],
    },
  },
  {
    files: ['src/**/*.vue'],
    rules: {
      'no-restricted-properties': ['error', ...findingElements,
        { property: 'addEventListener', message: 'Use `@event` in the template, or `useEventListener` from @vueuse/core. Both stop with the component.' }],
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
    rules: { 'vue/no-restricted-html-elements': 'off' },
  },
  // One way to use the open Breakdown. See "The open Breakdown" in CODING_STANDARDS.md.
  {
    files: [
      'src/views/Breakdown{Editor,Watch,Cut,Print}View.vue', 'src/composables/segment{List,Playback}.ts',
      'src/components/{VideoPanel,VideoFileInput,HandoutSheet,HandoutStage,HandoutParts,SegmentCard,SegmentTitleInput,AddSegmentMenu}.vue',
    ],
    rules: {
      '@typescript-eslint/no-restricted-imports': ['error', {
        paths: [
          { name: 'vue-router', message: 'Use `go` and `address` of the open Breakdown.' },
        ],
        patterns: [{
          regex: '/(drive\\w*|\\w+Drive|local\\w*|store|openFolder|deleting|moving|editLease|(Local|Drive)\\w*\\.vue)$|/lib/(drive|local)/',
          message: 'This screen works wherever a Breakdown is kept. Add what it needs to src/composables/openBreakdown.ts, for LocalView and DriveView.',
        }],
      }],
    },
  },
  // Type checking accepts `v-model` on a read-only property, although it assigns to it.
  {
    files: ['src/views/Breakdown{Watch,Cut,Print}View.vue', 'src/components/{VideoPanel,HandoutSheet,HandoutStage,HandoutParts,SegmentCard}.vue'],
    rules: {
      'vue/no-restricted-syntax': ['error', {
        selector: "VAttribute[directive=true][key.name.name='model'] > VExpressionContainer > MemberExpression",
        message: 'This component can’t change the Breakdown with `v-model`. The editor does that, and others emit what should change.',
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
