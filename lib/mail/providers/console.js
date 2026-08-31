// Prints instead of sending. The default in development, deliberately.
//
// Every destructive mistake made while building this platform's predecessor
// reached a person by email — a nudge to teams who had done the work, a
// "you have not checked in" to somebody sitting in the room. A provider that
// cannot reach anybody is the cheapest possible guard against that, and it
// should be what you get when you have not configured anything.
export const name = 'console'

export async function send(message) {
  const line = '─'.repeat(72)
  console.log(`\n${line}\nTO      ${[].concat(message.to).join(', ')}`)
  if (message.cc?.length) console.log(`CC      ${[].concat(message.cc).join(', ')}`)
  console.log(`FROM    ${message.from}`)
  console.log(`SUBJECT ${message.subject}`)
  if (message.tags) console.log(`TAGS    ${JSON.stringify(message.tags)}`)
  // Headers are shown because this provider exists to answer one question —
  // what would actually go out — and it was answering it incompletely. The
  // provider people use to check a message before sending it should not be the
  // one hiding part of the message.
  for (const [k, v] of Object.entries(message.headers || {})) console.log(`${k}: ${v}`)
  console.log(line)
  console.log(message.text || '(no text body)')
  console.log(line)
  return { id: `console-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` }
}
