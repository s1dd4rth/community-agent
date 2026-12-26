// The crew screen's IN / OUT mode, as the full-width band the crew sees.
//
// Plain JS so a node test can load it. The mode is never left unset: nothing chosen is IN, because
// a hall full of people arriving is the normal state and a screen stuck on OUT is the mistake this
// band exists to prevent (one DevFest session logged 2 check-ins and 259 check-outs). OUT is amber
// and IN is green, so the two cannot be mistaken from across a corridor.
const BANDS = {
  in: { mode: 'in', label: 'IN', colour: '#1e8e3e' },
  out: { mode: 'out', label: 'OUT', colour: '#b06000' },
}

/** @returns {{ mode: 'in'|'out', label: string, colour: string }} */
export const modeBand = (mode) => BANDS[mode === 'out' ? 'out' : 'in']
