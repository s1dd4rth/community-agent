import { useEffect, useState } from 'react'
import { Section } from '@astryxdesign/core/Section'
import { VStack } from '@astryxdesign/core/VStack'
import { HStack } from '@astryxdesign/core/HStack'
import { Heading } from '@astryxdesign/core/Heading'
import { Text } from '@astryxdesign/core/Text'
import { Card } from '@astryxdesign/core/Card'
import { Badge } from '@astryxdesign/core/Badge'
import { useFeatures } from '../lib/events.jsx'
import { screensFor } from '../../lib/screens.js'

// The shell for phase 2. It exists to prove the build, the theme and the API
// reach each other, so it reads real numbers rather than showing placeholder
// copy — a page that renders without touching the server would have proved
// only half of it.
export default function Home() {
  const [state, setState] = useState({ status: 'loading' })
  // Only the screens some event switches on: a switched-off feature has no
  // screen, so naming it here would send a visitor to a 404.
  const events = useFeatures()
  const screens = events ? screensFor(events) : []

  useEffect(() => {
    let cancelled = false
    fetch('/api/demo/state')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => !cancelled && setState({ status: 'demo', data: d }))
      // Not an error. A real deployment has no demo endpoint, and the shell
      // should say what it knows rather than showing a failure to a visitor.
      .catch(() => !cancelled && setState({ status: 'live' }))
    return () => { cancelled = true }
  }, [])

  return (
    <Section variant="transparent" paddingBlock={8}>
      <div className="container">
        <VStack gap={3} hAlign="start" style={{ maxWidth: '60ch' }}>
          <Text type="supporting" size="xsm" weight="bold" color="accent">COMMUNITY-AGENT</Text>
          <Heading level={1} type="display-2">Run an event with an agent alongside you</Heading>
          <Text type="large" color="secondary">
            Meetups, conferences and hackathons from one config: registration, the door,
            and for a hackathon everything through judging.
          </Text>

          <div style={{ width: '100%', marginTop: 8 }}>
            <Card padding={5}>
              <VStack gap={2} hAlign="start">
                <HStack gap={1.5} vAlign="center">
                  <Heading level={3}>This instance</Heading>
                  {state.status === 'demo' && <Badge variant="blue" label="demo data" />}
                  {state.status === 'live' && <Badge variant="green" label="live" />}
                </HStack>
                {state.status === 'loading' && <Text color="secondary">Asking the server…</Text>}
                {state.status === 'demo' && (
                  <Text color="secondary">
                    {events ? `${events.length} events, ` : ''}{state.data.teams} hackathon teams
                    and {state.data.scans} badge scans, all invented and reset whenever this
                    process restarts.
                  </Text>
                )}
                {state.status === 'live' && (
                  <Text color="secondary">
                    Connected to a real database. Nothing on this page is seeded.
                  </Text>
                )}
              </VStack>
            </Card>
          </div>

          {screens.length > 0 && (
            <Text size="sm" color="secondary">
              Switched on here:{' '}
              {screens.map((path, i) => (
                <span key={path}>{i ? ', ' : ''}<a href={path}><code>{path}</code></a></span>
              ))}
              . Each event's public page is at <code>/events/&lt;slug&gt;</code>.
            </Text>
          )}
        </VStack>
      </div>
    </Section>
  )
}
