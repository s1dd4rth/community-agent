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

  // Optional modules. Each creates its own tables only when switched on, so an
  // event that wants none of them does not carry the schema.
  modules: {
    milestones:  true,   // a checklist committed into each team's repository
    mentorNotes: true,   // notes and recommendations from mentors
    coach:       false,  // automated feedback on proposals before a human reads
  },

  // Only used when modules.milestones is on. Each item needs a `recovery` line:
  // what to CUT when you arrive at this checkpoint and are not there. That is
  // the useful half — a milestone that only says what should be true is
  // decoration; one that says what to abandon is a decision already made at 3 AM
  // when you cannot make it.
  milestones: [
    { id: 'pre', title: 'Before the day', items: [
      { id: 'repo',     text: 'Every member can push to the repository',
        recovery: 'A 404 means an invitation is waiting. Open <repo>/invitations while signed in as the invited account — the repo is private, so GitHub hides it rather than saying you lack access.' },
      { id: 'user',     text: 'One conversation with a real user, written down in the repo',
        recovery: 'If you have not spoken to anyone, do it today. One phone call. Impact is the heaviest thing scored and this is the last day it is possible.' },
      { id: 'scaffold', text: 'Scaffolding runs on every laptop, not just one',
        recovery: 'Drop to the simplest stack somebody on the team already knows. The morning of is the worst possible time to learn a framework.' },
    ] },
    { id: 'day', title: 'On the day', items: [
      { id: 'core',   text: 'The core path works end to end on one happy input',
        recovery: 'Stop adding anything and delete the half-built second feature. One working path beats three broken ones.' },
      { id: 'pushed', text: 'Everything is pushed — nobody\'s work exists only on a laptop',
        recovery: 'Push now, broken or not. A laptop that dies with the only copy has ended somebody\'s weekend before.' },
      { id: 'unsure', text: 'You can say in one sentence what it does when it is not sure',
        recovery: 'A confident wrong answer is worse than no answer in almost every project. Decide the "I do not know" path.' },
    ] },
    { id: 'end', title: 'Before the deadline', items: [
      { id: 'freeze',   text: 'Feature freeze — only fixes, polish and the demo',
        recovery: 'There is no recovery for this one. Start something new now and you will be debugging it when you should be demoing.' },
      { id: 'rehearse', text: 'Demo run twice, once by someone who did not build that part',
        recovery: 'They will click the wrong thing, which is exactly what a judge will do.' },
      { id: 'readme',   text: 'README says what it does, what it cannot do, and how to run it',
        recovery: 'Naming your own limits reads as judgement, not weakness. And a missing run command is how a working project demos badly.' },
    ] },
  ],

  mail: {
    from: 'Build for Good <hello@example.org>',
    replyTo: 'hello@example.org',
    // resend | smtp | console. Console prints instead of sending — the right
    // default until you are certain.
    provider: 'console',
  },

  // Only read when modules.coach is on. What reviews a proposal before a human
  // does; the review is sent to the team, so treat this as a mail path.
  //
  //   echo    prints the prompt and returns no verdict. Cannot reach a model.
  //           Run one sweep on this and READ what you were about to ask.
  //   gemini  one HTTPS call, no dependency. Needs GEMINI_API_KEY.
  //   adk     Google's Agent Development Kit. Needs `npm install @google/adk`.
  //           Worth it only if you give the coach tools — otherwise it is the
  //           same review as gemini with more moving parts.
  //
  // `model` is pinned on purpose. A floating alias can change mid-round, and
  // then two teams were held to standards that were not the same.
  coach: {
    provider: 'echo',
    model: 'gemini-3.6-flash',
  },

  // ── the pages people read ──────────────────────────────────────────────────
  //
  // Each becomes a page at its slug: `faq` is served at /faq. Three kinds cover
  // what an event actually publishes:
  //
  //   qa        questions and answers
  //   sections  headed blocks of prose — a code of conduct, rules, an
  //             explanation of how something works
  //   schedule  groups of times with things happening at them. An agenda and a
  //             run-up timeline are the same shape, which is why they are not
  //             two different features.
  //
  // `a`, `body` and `intro` take a string or an array of strings; an array is
  // paragraphs. Text is rendered as TEXT, never as markup, so an angle bracket
  // in an answer shows up as an angle bracket.
  //
  // UNLIKE EVERYTHING ABOVE, A MISTAKE HERE IS NOT FATAL. The rest of this file
  // is validated strictly and refuses to start, because a wrong scan kind
  // surfaces at 3 AM as a refused badge. A malformed page is just dropped, and
  // says so at /api/content — editing the FAQ on the morning of the event
  // should never be able to stop check-in.
  //
  // Delete all of this if you would rather host your own site. Nothing else
  // depends on it.
  content: {
    pages: [
      {
        slug: 'faq',
        title: 'Questions',
        kind: 'qa',
        items: [
          {
            q: 'Do I need a team to register?',
            a: 'No. Register on your own and form a team when you arrive — most people do.',
          },
          {
            q: 'What does it cost?',
            a: 'Nothing.',
          },
          {
            q: 'I have never been to one of these. Is it for me?',
            a: [
              'Yes. Most people at any given hackathon are at their first.',
              'Bring a laptop and something you are curious about. That is genuinely the whole list.',
            ],
          },
        ],
      },
      {
        slug: 'conduct',
        title: 'Code of conduct',
        kind: 'sections',
        intro: 'This applies to everyone here, including the people running it.',
        items: [
          {
            title: 'What we expect',
            body: [
              'Treat everyone as a colleague you will meet again. Most people here have never met each other, and the tone of the room is set in the first hour.',
              'Be generous with help. Nothing you do for another team costs you anything in judging.',
            ],
          },
          {
            title: 'What is not acceptable',
            body: 'Harassment of any kind, in person or online. If you are not sure whether something counts, it counts.',
          },
          {
            title: 'If something happens',
            body: 'Find any organiser, in person or by phone. You will be believed, and you decide what happens next.',
          },
        ],
      },
      {
        slug: 'agenda',
        title: 'The weekend',
        kind: 'schedule',
        items: [
          {
            label: 'Saturday',
            slots: [
              { at: '09:00', title: 'Doors and check-in' },
              { at: '10:30', title: 'Building starts', kind: 'key' },
              { at: '13:00', title: 'Lunch', kind: 'meal' },
              { at: '17:00', title: 'Teams going home leave', detail: 'Come back at 09:00 tomorrow.' },
            ],
          },
          {
            label: 'Sunday',
            slots: [
              { at: '09:00', title: 'Doors' },
              { at: '12:00', title: 'Building stops', kind: 'key' },
              { at: '13:00', title: 'Demos at your table' },
              { at: '16:00', title: 'Closing' },
            ],
          },
        ],
      },
    ],
  },
}
