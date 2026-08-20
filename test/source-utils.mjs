// Reading source in a test, without being fooled by prose about the source.
//
// Not a .test.mjs file on purpose: the suite's glob is `test/**/*.test.mjs`, so
// this is a helper rather than a file of assertions that never assert.
//
// This exists because the same mistake happened twice. A test checking that
// form fields are labelled read a comment containing the word `<label>` as the
// end of a JSX tag and failed a field that was correctly labelled. A test
// checking that the content renderer never injects HTML matched the comment
// saying it never injects HTML.
//
// Both were the test being wrong about code that was right, which is the worst
// kind of failure: it trains you to edit the assertion until it passes.

/** Source with `//` and block comments removed, so prose cannot be read as code. */
export function withoutComments(src) {
  let out = ''
  for (let i = 0; i < src.length; i++) {
    if (src.startsWith('//', i)) {
      const nl = src.indexOf('\n', i)
      if (nl < 0) break
      i = nl
      out += '\n'
      continue
    }
    if (src.startsWith('/*', i)) {
      const end = src.indexOf('*/', i + 2)
      if (end < 0) break
      i = end + 1
      continue
    }
    out += src[i]
  }
  return out
}

/**
 * The opening tag of an element, honouring braces so `onChange={(e) => …}` is
 * not mistaken for its end.
 */
export function openingTag(src, from) {
  let depth = 0
  for (let i = from; i < src.length; i++) {
    const c = src[i]
    if (c === '{') depth++
    else if (c === '}') depth--
    else if (c === '>' && depth === 0) return src.slice(from, i)
  }
  return src.slice(from)
}
