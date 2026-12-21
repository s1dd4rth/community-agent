// `community-agent report`: what happened at an event, as Markdown or JSON,
// every figure with the number it is out of and every section with the table it
// was read from. Read-only: it counts and writes nothing but the --out file.
// A section whose feature was off reads "Not collected (<feature> was off)".
// Names, addresses and comments are never in it, so it can be shared as it is.
import { resolve } from 'node:path'
import { writeFileSync } from 'node:fs'
import { readConfigModule } from '../config.js'
import { getEvent } from '../events.js'
import { buildReport, toMarkdown } from '../report.js'
import { CliError, CONFIG_FILE, parseFlags, withDb } from './project.js'
import { inProject } from './send.js'

const OPTIONS = {
  event: { type: 'string' },
  out: { type: 'string' },
  json: { type: 'boolean' },
}

export const USAGE = 'community-agent report --event <slug> [--out <file.md>] [--json]'

export async function run(argv, io) {
  let flags
  try {
    flags = parseFlags(argv, OPTIONS)
    if (!flags.event) throw new Error('--event is required')
    if (flags.out !== undefined && !flags.out.trim()) throw new Error('--out needs a file name')
  } catch (e) {
    io.err(`${e.message}\n\nUsage: ${USAGE}`)
    return 2
  }
  try {
    return await report(flags, io)
  } catch (e) {
    if (!(e instanceof CliError)) throw e
    io.err(e.message)
    return e.code
  }
}

async function report(flags, io) {
  let config
  try { config = await readConfigModule(resolve(io.cwd, process.env.COMMUNITY_CONFIG || CONFIG_FILE)) } catch (e) { throw new CliError(e.message) }
  let event
  try { event = getEvent(config, flags.event) } catch (e) { throw new CliError(e.message) }
  const built = await inProject(io.cwd, () => withDb(() => buildReport(event.slug, { event })))
  const text = flags.json ? JSON.stringify(built, null, 2) : toMarkdown(built).trimEnd()
  if (flags.out) {
    const file = resolve(io.cwd, flags.out)
    writeFileSync(file, `${text}\n`)
    io.out(`Wrote ${file}`)
  } else {
    io.out(text)
  }
  return 0
}
