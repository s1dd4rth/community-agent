import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'

// Deliberately not a style guide.
//
// This exists for one class of bug and is scoped to it. `vite build` compiles
// JSX; it does not resolve identifiers, so a component referencing a helper
// that was never defined in that file builds cleanly, passes a green suite, and
// renders a blank white page. That happened: a `first()` helper was carried
// over in an idiom from another page and never declared, and the team screen
// shipped to the live demo as a ReferenceError in a branch no test rendered.
//
// Nothing here has an opinion about quotes, semicolons or line length. Adding
// those turns every future diff into an argument about formatting, and the
// point is to catch the mistakes that a person cannot see by reading.
export default [
  {
    files: ['**/*.js', '**/*.mjs', '**/*.jsx'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser, ...globals.node },
    },
    linterOptions: { reportUnusedDisableDirectives: true },
    rules: {
      // The one that matters.
      'no-undef': 'error',

      // A variable nobody reads is usually the wreckage of a rename, and the
      // half that got missed is often still being used somewhere else.
      'no-unused-vars': ['error', {
        args: 'none',
        varsIgnorePattern: '^_',
        caughtErrors: 'none',
      }],

      // Each of these is a silent-wrong-answer, not a tidiness question.
      'no-dupe-keys': 'error',          // the second one wins and the first vanishes
      'no-dupe-class-members': 'error',
      'no-unreachable': 'error',
      'no-cond-assign': 'error',        // `if (x = 1)` is always true
      'no-constant-condition': 'error',
      'no-self-compare': 'error',
      'no-unsafe-negation': 'error',
      'use-isnan': 'error',             // `x === NaN` is never true
      'valid-typeof': 'error',          // `typeof x === 'strng'` is never true
    },
  },
  {
    // JSX components are referenced by the compiler, not by name in scope.
    files: ['src/**/*.jsx'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'no-unused-vars': ['error', {
        args: 'none',
        varsIgnorePattern: '^(_|[A-Z])',
        caughtErrors: 'none',
      }],

      // A hook called conditionally corrupts the state of every hook after it.
      // Always a bug, never a preference.
      'react-hooks/rules-of-hooks': 'error',

      // A warning rather than an error, and installed mainly so that the
      // disable comments already in the scanner mean something: they were
      // written for a linter this repository did not have, so they silenced
      // nothing. A stale closure over the offline queue is a real failure mode
      // here — but the existing suppressions were considered decisions, and a
      // new tool should not quietly overrule them on the way in.
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  { ignores: ['dist/**', 'node_modules/**'] },
]
