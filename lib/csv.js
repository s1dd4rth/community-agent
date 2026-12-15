// A small RFC 4180 reader: quoted fields may hold commas, doubled quotes and
// line breaks. A UTF-8 byte order mark (Excel adds one) is dropped, CRLF and LF
// both end a row, and rows with nothing in them (a blank line, a row of bare
// commas) are skipped. Header names are trimmed; cell values are left as
// written, because a name's spacing is the caller's business.

function records(text) {
  const out = []
  let row = []
  let cell = ''
  let quoted = false
  const endCell = () => { row.push(cell); cell = '' }
  const endRow = () => { endCell(); out.push(row); row = [] }

  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') cell += c
      else if (text[i + 1] === '"') { cell += '"'; i += 1 }
      else quoted = false
    } else if (c === '"' && cell === '') quoted = true
    else if (c === ',') endCell()
    else if (c === '\n') endRow()
    else if (c === '\r') { if (text[i + 1] === '\n') i += 1; endRow() }
    else cell += c
  }
  if (cell !== '' || row.length) endRow()
  return out
}

/** @returns {Record<string, string>[]} one object per data row, keyed by header */
export function parseCsv(text) {
  const all = records(String(text).replace(/^﻿/, ''))
    .filter((r) => r.some((c) => c.trim() !== ''))
  if (!all.length) return []
  const headers = all[0].map((h) => h.trim())
  return all.slice(1).map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ''])))
}
