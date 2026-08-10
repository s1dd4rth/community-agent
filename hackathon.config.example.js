// Copy to hackathon.config.js and edit. This is the whole event.
//
// Everything here was hardcoded somewhere in the system this platform came
// from. Each field exists because changing it meant editing code.
export default {
  event: {
    name: 'Build for Good 2027',
    start: '2027-03-06',
    end: '2027-03-07',
    timezone: 'Asia/Kolkata',
    venue: 'Your College, Your City',
    site: 'https://example.org',
  },

  // Teams pick one. Awards are decided inside a track, so a small track is not
  // competing with a large one.
  tracks: [
    { id: 'health',       label: 'AI for Good Health & Well-being',        colour: '#4285F4' },
    { id: 'institutions', label: 'AI for Strong Institutions',             colour: '#EA4335' },
    { id: 'hunger',       label: 'AI for Zero Hunger & Economic Growth',   colour: '#F9AB00' },
    { id: 'cities',       label: 'AI for Sustainable Cities & Climate',    colour: '#1E8E3E' },
  ],

  // Weights MUST sum to 1 — validation refuses anything else, because a
  // weighted total on an unexpected scale is invisible until you compare two
  // teams. Anchors are what a judge reads at the table; write them for someone
  // deciding in ninety seconds.
  rubric: {
    round: 'expo',
    dimensions: [
      { id: 'impact', label: 'Problem & real-world impact', weight: 0.30, anchors: {
        1: 'Generic problem, no identifiable user.',
        3: 'Real problem, plausible user, impact asserted but not evidenced.',
        5: 'Sharp problem for a named community, with evidence it matters.' } },
      { id: 'progress', label: 'Working progress demonstrated', weight: 0.25, anchors: {
        1: 'Slides and mockups only; nothing runs.',
        3: 'Core path works end to end on happy inputs.',
        5: 'Substantially working, demoed live on real input, including the hard part.' } },
      { id: 'technical', label: 'Technical execution & meaningful AI', weight: 0.20, anchors: {
        1: 'AI is decorative or a thin wrapper around a prompt.',
        3: 'Sensible use of models; architecture holds together.',
        5: 'AI genuinely load-bearing, real judgement on trade-offs.' } },
      { id: 'deployability', label: 'Deployability & continuity', weight: 0.15, anchors: {
        1: 'Runs on one laptop and nowhere else.',
        3: 'Deployable with work; a plausible path to users.',
        5: 'Live and usable, with a concrete plan and appetite to continue.' } },
      { id: 'collaboration', label: 'Collaboration & learning', weight: 0.10, anchors: {
        1: 'One person did everything.',
        3: 'Work shared; team can explain what they learned.',
        5: 'Genuinely shared, clear growth, generous with other teams.' } },
    ],
  },

  // Three per track, each decided on ONE dimension rather than the total — so a
  // team that is not strongest overall can still win something it is best at.
  awards: {
    perTrack: [
      { id: 'framing',    label: 'Best Problem Framing', dimension: 'impact' },
      { id: 'ai',         label: 'Best Use of AI',       dimension: 'technical' },
      { id: 'deployable', label: 'Most Deployable',      dimension: 'deployability' },
    ],
  },

  // Everything a badge can be scanned FOR. `prerequisite` gates one on another;
  // `eligibility` names a rule the platform asks your data about — omit it and
  // everyone is eligible.
  //
  // Nothing else may be scanned before check-in. That single line is what stops
  // an unregistered walk-in collecting lunch.
  scanKinds: [
    { id: 'checkin',   label: 'Check-in',      day: 1, group: 'entry', prerequisite: null },
    { id: 'lunch_d1',  label: 'Lunch — Day 1', day: 1, group: 'meal',  prerequisite: 'checkin' },
    { id: 'dinner_d1', label: 'Dinner — Day 1',day: 1, group: 'meal',  prerequisite: 'checkin',
      // Only teams staying overnight. Evaluated against team attributes, so the
      // scanner and the dashboard cannot disagree about who is entitled.
      eligibility: { source: 'team', path: 'overnight', equals: true } },
    { id: 'goodies',   label: 'Goodie bag',    day: 1, group: 'swag',  prerequisite: 'checkin' },
    { id: 'certificate', label: 'Certificate', day: 2, group: 'swag',  prerequisite: 'checkin' },
  ],

  mail: {
    from: 'Build for Good <hello@example.org>',
    replyTo: 'hello@example.org',
    // resend | smtp | console. Console prints instead of sending — the right
    // default until you are certain.
    provider: 'console',
  },
}
