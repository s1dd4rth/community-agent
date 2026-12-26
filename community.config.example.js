// Copy to community.config.js and edit. This is the whole community: who you
// are, how mail goes out, and every event you run — meetups, conferences and
// hackathons — in one list.
//
// Everything here was hardcoded somewhere in the system this platform came
// from. Each field exists because changing it meant editing code.
export default {
  // Every event's clock, unless the event names its own.
  timezone: 'Asia/Kolkata',

  // ── the community ──────────────────────────────────────────────────────────
  //
  // Who you are. The front page, every event page and every email name the
  // community from here, and `url` is the one canonical host everything
  // absolute is built from. `name` and `url` are required; the rest is
  // optional — present renders, absent leaves no trace.
  site: {
    name: 'Riverside Makers',
    tagline: 'Turn up, show something, argue about it.',
    description:
      'A community in Your City for people who build things: developers, designers, '
      + 'testers and founders. We meet monthly to show work and disagree usefully.',
    // One canonical host, stated once. Everything absolute reads it.
    url: 'https://example.org',
    city: 'Your City',
    subscribeUrl: 'https://groups.example.org/riverside-makers',

    // The people who run this. A community is not an anonymous brand, and this
    // is the fact that says so — on the homepage and on every event page, in
    // structured data, so a search engine can tell that the name here and the
    // profile elsewhere are one person rather than two.
    //
    // `url` is their own site. `sameAs` is every OTHER page that is also them:
    // never repeat `url` there, and never list an employer, which would assert
    // that the person and the company are the same entity.
    organisers: [
      {
        name: 'Your Name',
        role: 'Convenor',
        url: 'https://your-own-site.example',
        sameAs: ['https://www.linkedin.com/in/you'],
      },
      { name: 'A Co-organiser', role: 'Co-organizer', sameAs: ['https://www.linkedin.com/in/them'] },
    ],

    // ISO 4217. Required before any event's price is published: "650" is a
    // different fact in rupees, dollars and yen, and structured data has
    // nowhere to put an amount with no unit. Without this, a price set on an
    // event is reported as a problem and dropped rather than guessed at.
    // currency: 'INR',

    // The date THIS deployment's own mail path went live.
    //
    // Only for a community that migrated. Registrations older than this came
    // from whatever ran the events before and never had a confirmation to
    // send, so the dashboard's "was this person told?" panel would otherwise
    // report every one of them as a failure — and a panel that reads 67 when
    // the answer is 0 is a panel people stop reading. Leave it out if this
    // instance has sent every message it ever owed.
    // mailLiveFrom: '2027-01-15',

    // Which calendar day a page view is filed under, as a plain offset.
    // Written out rather than derived from `timezone`: turning
    // "Asia/Kolkata" into a number is a daylight-saving question, and this is
    // not one — it is which day a row belongs to. Leave it out and the counter
    // files by UTC, which puts the day boundary in the middle of the morning
    // for anybody far enough east to notice.
    // utcOffset: '+05:30',

    // The mail providers the registration form measures a typo against, so it
    // can ask "did you mean gmail.com?" about a gmial.com. Leave it out and it
    // uses a built-in list, which is one community's demographics — sensible
    // for them, wrong for a cohort whose registrants are mostly somewhere else.
    //
    // If you set it, include the REAL domains that sit one edit from another in
    // your list, or those people get corrected out of their own address: that
    // is exactly why the default carries both mail.com and gmail.com. An empty
    // array turns the suggestion off entirely, which is a fine answer if you
    // would rather never guess.
    // emailDomains: ['gmail.com', 'naver.com', 'daum.net', 'kakao.com'],
  },

  // ── the events ─────────────────────────────────────────────────────────────
  //
  // Every gathering the community runs, past and upcoming, in any order — the
  // pages sort them. Each needs a `slug` (its address, /events/<slug>), a
  // `title` and a `start` date. `type` is hackathon | conference | meetup
  // (meetup if omitted) and is only a preset: it decides which features start
  // switched on, and `modules` changes any of them. `timezone` defaults to the
  // config-wide one above. `album` is a link to the photos, shown on the page.
  events: [
    {
      // Past, and written up. `after` is the half people link to and the half
      // that usually never gets written.
      slug: 'what-testing-is-for',
      title: 'What testing is actually for',
      type: 'meetup',
      start: '2026-02-21',
      format: 'webinar',
      attendance: 'online',
      recording: 'dQw4w9WgXcQ',
      speakers: [{ name: 'D. Speaker' }],
      before: ['A session on why most test suites measure the wrong thing.'],
      after: [
        'The room split on whether coverage is ever worth reporting.',
        'What held up: a test nobody has seen fail is a guess about what the code does.',
      ],
    },
    {
      // Upcoming: this one carries a registration form, because it has not
      // happened yet and there is no external registrationUrl. A conference
      // starts with registration and check-in at the door on.
      slug: 'riverside-conf-27',
      type: 'conference',
      title: 'Riverside Conf 2027',
      start: '2027-04-17',
      time: '09:30',
      attendance: 'offline',
      venue: 'The Old Library',
      city: 'Your City',
      speakers: [{ name: 'C. Speaker', role: 'Designer', url: 'https://example.org/c' }],

      // What it costs, in whole units of site.currency. A NUMBER, so 0 means
      // free and says so on the page; leaving it out means nobody has said,
      // which is a different fact and is published as neither.
      // price: 0,

      // The poster. Becomes og:image, which is what a link to this page looks
      // like everywhere it gets pasted. Without one the card degrades to a
      // small preview rather than claiming a large image it does not have.
      // poster: '/posters/riverside-conf-27.png',

      // The photos, once there are some.
      // album: 'https://photos.example.org/riverside-conf-27',
      before: [
        'A day on making things people keep.',
        'Most software is abandoned within a year of being finished. We will look at three things that were not, and ask what they had in common.',
      ],
      // The day's halls and sessions, in the event's wall clock. (A plain list
      // of { at, title } is the running order the event page prints instead;
      // this block is what check-in to a talk reads. `key` defaults to
      // <hall>-<YYYYMMDD>-<HHMM>; `kind` is talk | keynote | workshop | break;
      // `countable: false` marks a warm-up that should not count as a talk.)
      agenda: {
        halls: [
          { key: 'main', name: 'Main Hall', place: 'Ground floor' },
          { key: 'studio', name: 'Studio', place: 'First floor' },
        ],
        // The people, by key; a session's `speakers` names them. email,
        // tagline, bio and photo_url are optional.
        speakers: [
          { key: 'c-speaker', name: 'C Speaker', tagline: 'Maintainer', email: 'c.speaker@example.org' },
          { key: 'd-speaker', name: 'D Speaker', tagline: 'Platform engineer' },
          { key: 'e-speaker', name: 'E Speaker', bio: 'Has rewritten it three times.' },
        ],
        sessions: [
          { hall: 'main', start: '09:30', end: '10:00', title: 'Welcome', kind: 'keynote', countable: false },
          { hall: 'main', start: '10:00', end: '10:45', title: 'Software people keep', speakers: ['c-speaker'] },
          { hall: 'studio', start: '10:00', end: '10:45', title: 'Maintaining what you shipped', speakers: ['d-speaker'] },
          { hall: 'main', start: '10:45', end: '11:15', title: 'Tea', kind: 'break' },
          { hall: 'main', start: '15:00', end: '15:45', title: 'What the third rewrite taught us', speakers: ['e-speaker'] },
          { hall: 'studio', start: '15:00', end: '16:30', title: 'Workshop: a repository that lasts', kind: 'workshop' },
        ],
      },

      // Certificates, by kind. A participation rule counts the door and talks,
      // never minutes: { door: true }, { talks: N }, { talks: N, of: 'all' },
      // { anyOf: [...] } or { allOf: [...] }. Volunteer and speaker take no
      // rule: every confirmed one gets a certificate. `wording` may use
      // {{name}}, {{event_title}}, {{date}} and {{talks}}; `signature` and
      // `background` are PNG or JPEG paths; `font` is a .ttf for names the
      // standard PDF font cannot draw (Tamil, Devanagari).
      certificates: {
        // font: 'assets/fonts/NotoSans.ttf',
        kinds: {
          participation: {
            rule: { anyOf: [{ door: true }, { talks: 3 }] },
            title: 'Certificate of participation',
            wording: '{{name}} took part in {{event_title}} on {{date}}.',
            signatories: [{ name: 'A Organiser', role: 'Lead organiser' }],
          },
          volunteer: {
            title: 'Certificate of appreciation',
            wording: '{{name}} gave their time to {{event_title}} on {{date}}.',
            signatories: [{ name: 'A Organiser', role: 'Lead organiser' }],
          },
        },
      },
    },
    {
      // The hackathon. Everything below `before` is this event's own: its
      // tracks, rubric, awards, scan kinds and milestones are read only for
      // it, so a second hackathon next year carries its own.
      slug: 'build-for-good-27',
      type: 'hackathon',
      title: 'Build for Good 2027',
      start: '2027-03-06',
      end: '2027-03-07',
      venue: 'Your College',
      city: 'Your City',
      before: ['Two days, four tracks, and a demo at your table on the Sunday.'],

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

      // What this event switches on. `type: 'hackathon'` already ticks teams,
      // proposals, review, repos, judging, scanKinds, milestones, mentorNotes and
      // print; list only what you change. Each feature creates its tables only
      // when some event switches it on.
      modules: {
        coach: false,  // automated feedback on proposals before a human reads
      },

      // Only used when the milestones module is on. Each item needs a `recovery` line:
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

      // Only read when this event's coach module is on. What reviews a proposal before a human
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
    },
  ],

  mail: {
    from: 'Riverside Makers <hello@example.org>',
    replyTo: 'hello@example.org',
    // resend | usesend | smtp | console. Console prints instead of sending —
    // the right default until you are certain.
    provider: 'console',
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
