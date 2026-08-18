import { Section } from '@astryxdesign/core/Section'
import { VStack } from '@astryxdesign/core/VStack'
import { Heading } from '@astryxdesign/core/Heading'
import { Text } from '@astryxdesign/core/Text'
import { Link } from '@astryxdesign/core/Link'

export default function NotFound() {
  return (
    <Section variant="transparent" paddingBlock={10}>
      <div className="container">
        <VStack gap={2} hAlign="start" style={{ maxWidth: '48ch' }}>
          <Heading level={1}>Nothing here</Heading>
          <Text color="secondary">
            That address does not match a page. If you were sent a signed link and it has
            stopped working, say so rather than assuming it was meant for somebody else —
            a batch of them once went out signed with the wrong key.
          </Text>
          <Link href="/">Back to the start</Link>
        </VStack>
      </div>
    </Section>
  )
}
