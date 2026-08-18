import { forwardRef } from 'react'
import { Link as RouterDomLink } from 'react-router-dom'
import { Theme } from '@astryxdesign/core/theme'
import { LinkProvider } from '@astryxdesign/core/Link'
import { neutralTheme } from '@astryxdesign/theme-neutral/built'

// Astryx renders links by handing an `href` to whatever component it is given.
// React Router's Link wants `to`. This bridges the two, and falls back to a
// plain anchor for absolute and protocol URLs, which the router's Link does not
// handle — a mailto: through <Link> becomes a client-side navigation to a path
// that does not exist.
export const RouterLink = forwardRef(function RouterLink({ href, to, ...rest }, ref) {
  const dest = href ?? to
  const external = typeof dest === 'string' && /^(https?:|mailto:|tel:|#)/.test(dest)
  if (external) return <a ref={ref} href={dest} {...rest} />
  return <RouterDomLink ref={ref} to={dest ?? '#'} {...rest} />
})

export function AppProviders({ children }) {
  return (
    <Theme theme={neutralTheme} mode="light">
      <LinkProvider component={RouterLink}>{children}</LinkProvider>
    </Theme>
  )
}
