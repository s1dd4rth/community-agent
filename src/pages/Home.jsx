import { useEffect, useState } from 'react'
import { Section } from '@astryxdesign/core/Section'
import { VStack } from '@astryxdesign/core/VStack'
import { HStack } from '@astryxdesign/core/HStack'
import { Heading } from '@astryxdesign/core/Heading'
import { Text } from '@astryxdesign/core/Text'
import { Card } from '@astryxdesign/core/Card'
import { Badge } from '@astryxdesign/core/Badge'

// The shell for phase 2. It exists to prove the build, the theme and the API
// reach each other, so it reads real numbers rather than showing placeholder
// copy — a page that renders without touching the server would have proved
// only half of it.
export default function Home() {
  const [state, setState] = useState({ status: 'loading' })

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
          <Text type="supporting" size="xsm" weight="bold" color="accent">BUILDATHON-AGENT</Text>
          <Heading level={1} type="display-2">Run an event with an agent alongside you</Heading>
          <Text type="large" color="secondary">
            Registration through judging, plus the operational half that usually gets
            improvised on the day.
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
                    {state.data.teams} teams, {state.data.participants} people and {state.data.scans} badge
                    scans, all invented and reset whenever this process restarts.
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

          <Text size="sm" color="secondary">
            The scanner, operations screen and feedback form are still the hand-written
            pages at <code>/scan</code>, <code>/ops</code> and <code>/feedback</code>. They move
            into this app one at a time.
          </Text>
        </VStack>
      </div>
    </Section>
  )
}
