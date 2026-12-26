// What the day page's URL means, as plain JS so node can test it.
//
// Two links open the page: the pass link from the email (?r=<registration>&s=<signature>) and a
// hall poster scanned with the phone's own camera (/day?h=<hall code>). The poster link carries no
// pass, so the pass saved on this phone from an earlier visit is used for it.
//
// entryFromUrl(href, savedPass) returns
//   pass      { r, s } from the URL, else the saved pass, else null
//   hallCode  the CA1.<event>.<hall>.<in|out>.<sig> code in ?h=, or null
//   strip     true when ?h= is present, so the page removes it from the address bar and a
//             reload does not scan again
//   needsPass true when there is a hall code but no pass anywhere (show "open your pass link first")
export function entryFromUrl(href, savedPass) {
  let params
  try { params = new URL(String(href), 'https://example.invalid').searchParams } catch { params = new URLSearchParams() }
  const r = params.get('r')
  const s = params.get('s')
  const pass = r && s ? { r, s } : savedPass?.r && savedPass?.s ? { r: savedPass.r, s: savedPass.s } : null
  const h = params.get('h')
  const parts = String(h || '').trim().split('.')
  const hallCode = parts.length === 5 && parts[0] === 'CA1' ? parts.join('.') : null
  return { pass, hallCode, strip: h !== null, needsPass: Boolean(hallCode) && !pass }
}
