// The terminal, as one object the commands are given.
//
// Every command takes an `io` rather than reaching for process.stdin and
// console, so a test can drive `init` with scripted answers and read back what
// it printed — and so an agent can run the same command with `--yes` and know
// it will never sit waiting on a prompt nobody is going to answer.
import { createInterface } from 'node:readline'

/** `select 1` against a Postgres URL; throws when it cannot. */
export async function connectPostgres(url) {
  const { neon } = await import('@neondatabase/serverless')
  await neon(url)`select 1`
}

/**
 * The real terminal.
 *
 *   ask(question, { choices?, default? })  the answer, or the default on Enter.
 *     With choices, the answer is one of them: typed by number or by name.
 *   confirm(question, def)                 yes/no, `def` on Enter.
 *   connect(url)                           runs `select 1` against a Postgres
 *     URL and throws if it cannot. Here so a test can stand in for a database.
 */
export function createRealIo({ input = process.stdin, output = process.stdout } = {}) {
  // Lines are queued as they arrive and handed to questions in order. Piped
  // answers arrive all at once, before most questions are asked, and readline's
  // own question() drops any line that arrives while no question is pending.
  let rl = null
  let ended = false
  const lines = []
  const waiting = []
  const NO_MORE = 'No more input. Pass the answer as a flag, or --yes to take the defaults.'
  const open = () => {
    if (rl) return
    rl = createInterface({ input, terminal: false })
    rl.on('line', (l) => (waiting.length ? waiting.shift().resolve(l) : lines.push(l)))
    rl.on('close', () => {
      ended = true
      while (waiting.length) waiting.shift().reject(new Error(NO_MORE))
    })
  }

  function question(text) {
    open()
    output.write(text)
    if (lines.length) return Promise.resolve(lines.shift().trim())
    if (ended) return Promise.reject(new Error(NO_MORE))
    return new Promise((resolve, reject) => waiting.push({ resolve: (l) => resolve(l.trim()), reject }))
  }

  return {
    cwd: process.cwd(),
    out: (text) => output.write(`${text}\n`),
    err: (text) => process.stderr.write(`${text}\n`),

    async ask(q, { choices, default: def } = {}) {
      if (choices?.length) {
        choices.forEach((c, i) => output.write(`  ${i + 1}) ${c}\n`))
        for (;;) {
          const a = await question(`${q}${def ? ` [${def}]` : ''} `)
          if (!a && def) return def
          const n = Number(a)
          if (Number.isInteger(n) && n >= 1 && n <= choices.length) return choices[n - 1]
          const hit = choices.find((c) => c.toLowerCase() === a.toLowerCase())
          if (hit) return hit
          output.write(`  Type a number from 1 to ${choices.length}.\n`)
        }
      }
      const a = await question(`${q}${def ? ` [${def}]` : ''} `)
      return a || def || ''
    },

    async confirm(q, def = false) {
      const a = await question(`${q} ${def ? '[Y/n]' : '[y/N]'} `)
      return a ? /^y/i.test(a) : def
    },

    connect: connectPostgres,

    close() { rl?.close() },
  }
}
