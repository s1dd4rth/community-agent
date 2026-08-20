import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Every field a person types into can be identified by a person who cannot see
// it.
//
// This is a source check rather than a rendered one, and it is worth saying why
// rather than pretending otherwise: there is no DOM library in the project, and
// adding one to assert a property this simple would cost every contributor an
// install to run the suite. So it reads the JSX. That makes it a lint — it
// cannot see a label produced by a helper or a component — but the regression it
// guards is the one that actually happens: somebody adds a field with a
// placeholder and no label, because on screen a placeholder looks exactly like
// a label until it disappears on focus.
//
// Three inputs on the scanner had precisely that, found by auditing the
// deployed page rather than by reading the code.
const PAGES = join(process.cwd(), 'src', 'pages')

// Comments are stripped before scanning, and the tag walker honours braces.
// Both of those exist because this test failed on code that was correct: a
// comment mentioning a label element ended the tag early. The helper is shared
// with the content test, which was fooled the same way. See test/source-utils.mjs.
const { withoutComments, openingTag } = await import('./source-utils.mjs')

const files = readdirSync(PAGES).filter((f) => f.endsWith('.jsx'))

/**
 * Does a label in this file point at THIS field?
 *
 * The first version asked whether the file contained any `<label htmlFor=` at
 * all, which meant one labelled field vouched for every other field beside it.
 * Removing a label from a real page did not fail the test — found by trying it,
 * which is the only way a too-lenient guard is ever found.
 */
const labelPointsAt = (src, tag) => {
  const literal = tag.match(/\bid\s*=\s*"([^"]+)"/)
  if (literal) return new RegExp(`htmlFor=\\{?["\`]${literal[1]}["\`]\\}?`).test(src)

  // A generated id — `id={id}` inside a map. It cannot be resolved statically,
  // so the question becomes whether a label in this file is bound to the same
  // expression.
  const expr = tag.match(/\bid\s*=\s*\{([^}]+)\}/)
  if (expr) {
    const same = expr[1].replace(/\s+/g, '')
    return [...src.matchAll(/htmlFor=\{([^}]+)\}/g)]
      .some((m) => m[1].replace(/\s+/g, '') === same)
  }
  return false
}

test('every text field is labelled for somebody who cannot see it', () => {
  const unlabelled = []
  for (const file of files) {
    const src = withoutComments(readFileSync(join(PAGES, file), 'utf8'))
    for (const m of src.matchAll(/<(input|textarea)\b/g)) {
      const tag = openingTag(src, m.index)
      const labelled = /aria-label\s*=/.test(tag)
        || /aria-labelledby\s*=/.test(tag)
        || labelPointsAt(src, tag)
      if (!labelled) {
        const line = src.slice(0, m.index).split('\n').length
        unlabelled.push(`${file}:${line} <${m[1]}>`)
      }
    }
  }
  assert.deepEqual(unlabelled, [],
    `a placeholder is not a label — these fields cannot be identified:\n  ${unlabelled.join('\n  ')}`)
})

test('no text field is small enough to make iOS zoom on focus', () => {
  // Under 16px, Safari zooms the viewport when the field takes focus and the
  // person loses their place in the form. It is a layout bug that only ever
  // reproduces on a phone, which is where all of these are used.
  const small = []
  for (const file of files) {
    const src = withoutComments(readFileSync(join(PAGES, file), 'utf8'))
    for (const m of src.matchAll(/<(input|textarea)\b/g)) {
      const tag = openingTag(src, m.index)
      const size = tag.match(/fontSize:\s*([\d.]+)/)
      if (size && Number(size[1]) < 16) {
        small.push(`${file}:${src.slice(0, m.index).split('\n').length} at ${size[1]}px`)
      }
    }
  }
  assert.deepEqual(small, [], `these fields will zoom on an iPhone:\n  ${small.join('\n  ')}`)
})
