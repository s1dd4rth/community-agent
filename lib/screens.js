// The app's screens and the feature each one serves.
//
// Read on both sides: the server answers a screen whose feature no event has
// with a 404, and the app leaves it out of its route table. One list, so the
// two cannot disagree about what /judge needs. Plain data with no imports, so
// the browser bundle can take it as it is.
//
// /register is the app's own sign-up form, the hackathon's: it sits with teams.
// A meetup takes registrations on its event page instead.
// /certificate is deliberately absent: it is a server route that answers with a
// PDF (routes/certificate.js), not a screen of the app.
export const SCREENS = {
  '/scan': 'scanKinds',
  '/ops': 'scanKinds',
  '/checkin': 'checkin',
  '/judge': 'judging',
  '/print': 'print',
  '/register': 'teams',
  '/team': 'teams',
  '/feedback': 'feedback',
  '/feedback/summary': 'feedback',
  '/day': 'talkCheckin',
  '/crew': 'crew',
}

/** The events with `feature` switched on. `events` is listEvents() or GET /api/features' list. */
export const eventsWith = (events, feature) => (events || []).filter((e) => e.modules?.[feature])

/** The screen paths at least one event has the feature for. */
export const screensFor = (events) =>
  Object.keys(SCREENS).filter((path) => eventsWith(events, SCREENS[path]).length > 0)
