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

/**
 * The opening tag.
 *
 * Honours braces, so `onChange={(e) => …}` is not mistaken for its end, and
 * skips comments, so a note ABOUT a label sitting between the attributes does
 * not end the tag on the angle bracket in its prose. Both of those were found
 * the same way: by this test failing on a tag that was correctly labelled.
 */
function openingTag(src, from) {
  let depth = 0
  for (let i = from; i < src.length; i++) {
    if (src.startsWith('//', i)) { i = src.indexOf('\n', i); if (i < 0) break; continue }
    if (src.startsWith('/*', i)) { i = src.indexOf('*/', i) + 1; if (i < 1) break; continue }
    const c = src[i]
    if (c === '{') depth++
    else if (c === '}') depth--
    else if (c === '>' && depth === 0) return src.slice(from, i)
  }
  return src.slice(from)
}

const files = readdirSync(PAGES).filter((f) => f.endsWith('.jsx'))

test('every text field is labelled for somebody who cannot see it', () => {
  const unlabelled = []
  for (const file of files) {
    const src = readFileSync(join(PAGES, file), 'utf8')
    for (const m of src.matchAll(/<(input|textarea)\b/g)) {
      const tag = openingTag(src, m.index)
      const labelled = /aria-label\s*=/.test(tag)
        || /aria-labelledby\s*=/.test(tag)
        // An id is only a label if something points at it.
        || (/\bid\s*=\s*[{"]/.test(tag) && /<label\b[^>]*\bhtmlFor=/.test(src))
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
    const src = readFileSync(join(PAGES, file), 'utf8')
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
