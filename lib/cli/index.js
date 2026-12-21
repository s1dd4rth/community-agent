// The command router behind `community-agent <command>`.
//
// Each command is `run(argv, io)` returning an exit code, so a test drives it
// with a scripted io and a temp directory instead of a terminal. The usage
// lists only commands that work today: a command named there and answering
// "not yet" is a promise the tool is not keeping.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createRealIo } from './io.js'
import { run as init, USAGE as initUsage } from './init.js'
import { run as eventAdd, USAGE as eventAddUsage } from './event-add.js'
import { run as importCsv, USAGE as importCsvUsage } from './import.js'
import { run as agendaCommand, USAGE as agendaCommandUsage } from './agenda.js'
import { add as crewAdd, list as crewList, revoke as crewRevoke, USAGE as crewUsage } from './crew.js'
import { run as peopleImport, USAGE as peopleImportUsage } from './people.js'
import { run as missedCommand, USAGE as missedCommandUsage } from './missed.js'
import { run as postersCommand, USAGE as postersCommandUsage } from './posters.js'
import { run as sendCommand, USAGE as sendCommandUsage } from './send.js'
import { run as certificatesCommand, USAGE as certificatesCommandUsage } from './certificates.js'
import { run as statusCommand, USAGE as statusCommandUsage } from './status.js'
import { run as reportCommand, USAGE as reportCommandUsage } from './report.js'

import { scrub } from './project.js'

export { withDb } from './project.js'

// The older scripts keep working on their own (`node bin/setup.mjs`), so they
// are run as they are rather than rewritten: their output goes straight to the
// terminal and their exit code is the command's.
const script = (name) => fileURLToPath(new URL(`../../bin/${name}`, import.meta.url))
const viaScript = (name) => (argv, io) => new Promise((done) => {
  const child = spawn(process.execPath, [script(name), ...argv], { cwd: io.cwd, stdio: 'inherit' })
  child.on('error', (e) => { io.err(e.message); done(1) })
  child.on('exit', (code, signal) => done(code ?? (signal ? 1 : 0)))
})

const COMMANDS = {
  init,
  'event add': eventAdd,
  import: importCsv,
  agenda: agendaCommand,
  'crew add': crewAdd,
  'crew list': crewList,
  'crew revoke': crewRevoke,
  'people import': peopleImport,
  missed: missedCommand,
  posters: postersCommand,
  send: sendCommand,
  certificates: certificatesCommand,
  status: statusCommand,
  report: reportCommand,
  setup: viaScript('setup.mjs'),
  'mail:test': viaScript('send-test.mjs'),
  'key:check': viaScript('check-signing-key.mjs'),
}

// Each command's usage text, keyed like COMMANDS. The --help path and the
// skills test both read this one map. Commands that are plain scripts have no
// module, so they state their own flags here (setup and key:check take none).
export const COMMAND_USAGE = Object.freeze({
  init: initUsage,
  'event add': eventAddUsage,
  import: importCsvUsage,
  agenda: agendaCommandUsage,
  'crew add': crewUsage,
  'crew list': crewUsage,
  'crew revoke': crewUsage,
  'people import': peopleImportUsage,
  missed: missedCommandUsage,
  posters: postersCommandUsage,
  send: sendCommandUsage,
  certificates: certificatesCommandUsage,
  status: statusCommandUsage,
  report: reportCommandUsage,
  setup: 'community-agent setup',
  'mail:test': 'community-agent mail:test <address> [--event <slug>] [--send]',
  'key:check': 'community-agent key:check [<url>]',
})
const SCRIPTS = ['setup', 'mail:test', 'key:check']

// The command names, read-only, so a test can check what the skills mention.
export const COMMAND_NAMES = Object.freeze(Object.keys(COMMANDS))

export const USAGE = `community-agent: run community events with an AI agent alongside you

Usage: community-agent <command> [options]

Commands:
  init         set up a community and its first event (--yes takes every default)
  event add    add an event to community.config.js
  import       add buyers from a ticketing CSV export (dry run unless --commit)
  agenda       import the agenda and speakers from config, CSV or Sessionize (dry run unless --commit)
  crew add     make a crew link for a hall or for control; crew list, crew revoke
  people import  add volunteers from a CSV (name, email, role, hall); a hall gets a crew link (dry run unless --commit)
  missed       list the scans attendees say were missed; --accept <id> or --decline <id> decides one
  posters      write the hall posters (IN and OUT, with their QR codes) as SVG files to print
  send         email a segment of an event: registered, checked-in, not-checked-in, speakers, volunteers (dry run unless --send --confirm <count>)
  certificates email people their certificate links, one email per address (dry run unless --send --confirm <count>)
  status       per-event figures: registered, checked in, sent, teams, each out of its total
  report       the post-event report as Markdown or --json, every figure with its denominator (--out writes a file)
  setup        create the database tables the config's events need
  mail:test    send a test email: mail:test <address> [--event <slug>] [--send]
  key:check    check this machine's signing key matches the server's

Run \`community-agent <command> --help\` for a command's options.`

export async function main(argv, io) {
  const own = !io
  io ||= createRealIo()
  try {
    const [first, second] = argv
    if (!first || first === '--help' || first === '-h' || first === 'help') {
      io.out(USAGE)
      return 0
    }
    const twoWord = second && COMMANDS[`${first} ${second}`]
    const name = twoWord ? `${first} ${second}` : first
    const command = COMMANDS[name]
    if (!command && argv.includes('--help')) {
      const family = COMMAND_NAMES.filter((k) => k.startsWith(`${first} `))
      if (family.length) { io.out(`Usage: ${[...new Set(family.map((k) => COMMAND_USAGE[k]))].join('\n')}`); return 0 }
    }
    if (!command) {
      io.err(`Unknown command: ${argv.join(' ')}\n\n${USAGE}`)
      return 2
    }
    const rest = argv.slice(twoWord ? 2 : 1)
    if (rest.includes('--help') && !SCRIPTS.includes(name)) {
      io.out(`Usage: ${COMMAND_USAGE[name]}`)
      return 0
    }
    return await command(rest, io)
  } catch (e) {
    // A failure nobody planned for still ends in one readable line and a
    // non-zero exit, not a stack trace in somebody's first five minutes.
    io.err(scrub(e?.message || String(e), process.env.DATABASE_URL))
    if (process.env.DEBUG) io.err(scrub(e?.stack || '', process.env.DATABASE_URL))
    return 1
  } finally {
    if (own) io.close?.()
  }
}
