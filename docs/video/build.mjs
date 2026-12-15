// Renders the explainer video from the real screens.
//
// HISTORY: this renders the buildathon-agent explainer, from before the project
// became community-agent. Its titles and repository link are that film's and
// are left as they were cut; re-rendering it would need a new script first.
//
//   node docs/video/build.mjs          → docs/video/buildathon-agent.mp4
//
// Every product shot in the film is a screenshot of the actual page taken at
// build time, not an image kept by hand — a promotional still that has drifted
// from the software is a lie with a long tail, and it always drifts.
//
// Chrome renders each scene, ffmpeg holds it for its duration and crossfades.
// No audio: the narration is burned in as captions so a voice track can be laid
// over the finished file without re-cutting it. Scene text lives in
// scenes.json, which is generated here so the script, the captions and the
// timings cannot disagree.
import { execFileSync } from 'node:child_process'
import { writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const WORK = join(HERE, '.build')
const CHROME = process.env.CHROME
  || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const W = 1920, H = 1080, FPS = 30, FADE = 0.6

const C = {
  bg: '#0f1115', card: '#1a1d24', line: '#2a2f3a', ink: '#f5f7fa', dim: '#9aa0a6',
  blue: '#4c8dff', ok: '#2ea24a', warn: '#d98218', bad: '#d13c34',
}

// ── the film ────────────────────────────────────────────────────────────────
// `caption` is the narration, shown on screen. `body` is what the scene shows.
const SCENES = [
  { id: 'title', secs: 4, caption: '',
    body: `<div class="center">
      <h1 class="logo">buildathon<span class="accent">-agent</span></h1>
      <p class="tag">Everything a hackathon needs after the sign-up form.</p>
    </div>` },

  { id: 'problem', secs: 11,
    caption: 'Registration is the easy half. The hard half is the weekend.',
    body: `<div class="pad">
      <h2>Registration is the easy half.</h2>
      <ul class="list">
        <li>400 badges</li><li>3 meal services</li><li>Who is entitled to what</li>
        <li>Mentors, judges, repositories</li>
        <li class="bad">…and a spreadsheet that becomes the single point of failure at 09:00 Saturday</li>
      </ul></div>` },

  { id: 'what', secs: 10,
    caption: 'That half, as software — with an agent alongside you.',
    body: `<div class="pad">
      <h2>Registration → teams → proposals → review → repos</h2>
      <div class="row">
        <div class="chip">the weekend loop</div><div class="chip">the day</div>
        <div class="chip">judging</div><div class="chip">after</div>
      </div>
      <p class="note">One dependency. No build step. Runs on Node, or as a single serverless function.</p>
    </div>` },

  { id: 'scanner', secs: 12, shot: 'scan.png', shotW: 420,
    caption: 'One page on a phone. Works offline. Nothing scans before check-in.',
    body: `<h2>The scanner</h2>
      <ul class="list tight">
        <li>Queues offline — venue wifi fails when 400 people arrive</li>
        <li><b>Nothing scans before check-in</b></li>
        <li class="ok">No refusal ever says "turn them away"</li>
      </ul>` },

  { id: 'ops', secs: 13, shot: 'ops.png', shotW: 980,
    caption: 'How much is left — against the people actually entitled to it.',
    body: `<h2>The floor</h2>
      <ul class="list tight">
        <li>Collected <b>of eligible</b> — per scan kind</li>
        <li>"Can collect now" apart from "behind a gate"</li>
        <li class="bad">Wrong denominator: a finished dinner reads 41%</li>
      </ul>` },

  { id: 'judging', secs: 11,
    caption: 'Normalised per judge. Distinct winners. Capacity checked in advance.',
    body: `<div class="pad">
      <h2>Judging</h2>
      <div class="row">
        <div class="stat"><b>per judge</b><span>scores normalised against their own spread</span></div>
        <div class="stat"><b>distinct</b><span>one team cannot take every award in a track</span></div>
      </div>
      <pre class="code">capacity({ teams: 111, judges: 7, windowMinutes: 120, judgesPerTeam: 2 })
<span class="bad">→ feasible: false · 3.8 minutes per team</span></pre>
      <p class="note">Ask the week before, not the afternoon of.</p></div>` },

  { id: 'after', secs: 11, shot: 'feedback.png', shotW: 900,
    caption: 'The response rate is the headline, not a footnote.',
    body: `<h2>After the event</h2>
      <ul class="list tight">
        <li>A signed link — no login, nothing required</li>
        <li><b>Under 30 replies the averages are hidden</b></li>
        <li>Distribution beside every mean</li>
      </ul>` },

  { id: 'agent', secs: 14,
    caption: 'Report only what you observed. Not what you attempted.',
    body: `<div class="center">
      <p class="eyebrow">the rule above the rest</p>
      <h1 class="rule">Report only what<br>you observed.</h1>
      <div class="row small">
        <div class="scar">a mail run printed <b>"9 sent"</b><span>all nine had failed</span></div>
        <div class="scar"><b>256</b> signed links sent<span>every one rejected — wrong key</span></div>
      </div></div>` },

  { id: 'guardrails', secs: 10,
    caption: 'Reads freely. Asks first before it touches a person.',
    body: `<div class="pad"><h2>What an agent may do alone</h2>
      <div class="cols">
        <div><p class="colhead ok">without asking</p><ul class="list tight">
          <li>Read anything</li><li>Any dry run</li><li>Summarise and cross-check</li></ul></div>
        <div><p class="colhead warn">ask a human first</p><ul class="list tight">
          <li>Mail to participants</li><li>Retiring anyone</li><li>Public artefacts</li><li>Deleting</li></ul></div>
      </div>
      <p class="note">Approval covers the thing approved — not the next thing like it.</p></div>` },

  { id: 'proof', secs: 13,
    caption: 'Built by running an event, not by imagining one.',
    body: `<div class="pad"><h2>Built by running an event</h2>
      <div class="figs">
        <div><b>1,031</b><span>registrations</span></div>
        <div><b>372</b><span>through the door</span></div>
        <div><b>1,877</b><span>badge scans</span></div>
        <div><b>204</b><span>scorecards</span></div>
      </div></div>` },

  { id: 'honest', secs: 10,
    caption: 'The designs are proven. This implementation has run zero events.',
    body: `<div class="center">
      <h2 class="plain">The designs are proven.<br><span class="dim">This implementation is new.</span></h2>
      <p class="tag">It has run zero events. That is in the README, and it stays<br>there until it is not true.</p>
    </div>` },

  { id: 'start', secs: 9,
    caption: 'Two files and a Postgres URL.',
    body: `<div class="pad"><h2>Start</h2>
      <pre class="code">git clone …/buildathon-agent
npm install
cp .env.example .env
cp community.config.example.js community.config.js
npm run setup
npm start</pre></div>` },

  { id: 'close', secs: 5, caption: '',
    body: `<div class="center">
      <h1 class="logo">buildathon<span class="accent">-agent</span></h1>
      <p class="tag mono">github.com/s1dd4rth/buildathon-agent</p>
      <p class="note">MIT</p></div>` },
]

const CSS = `
  *{box-sizing:border-box;margin:0;padding:0}
  body{width:${W}px;height:${H}px;background:${C.bg};color:${C.ink};
       font:400 30px/1.45 system-ui,-apple-system,sans-serif;overflow:hidden;position:relative}
  .stage{position:absolute;inset:0;display:flex;flex-direction:column;
         justify-content:center;padding:96px 110px 150px}
  .center{text-align:center;margin:auto}
  .logo{font-size:104px;font-weight:800;letter-spacing:-.045em}
  .accent{color:${C.blue}}
  .rule{font-size:92px;font-weight:800;letter-spacing:-.04em;line-height:1.08;margin-bottom:44px}
  h1.plain,h2.plain{font-size:66px;font-weight:800;letter-spacing:-.03em;line-height:1.15}
  h2{font-size:60px;font-weight:800;letter-spacing:-.03em;margin-bottom:34px}
  .tag{font-size:34px;color:${C.dim};margin-top:22px;line-height:1.5}
  .eyebrow{font-size:22px;letter-spacing:.22em;text-transform:uppercase;color:${C.dim};
           font-weight:700;margin-bottom:26px}
  .note{font-size:26px;color:${C.dim};margin-top:26px}
  .dim{color:${C.dim}}
  .mono{font-family:ui-monospace,Menlo,monospace;font-size:30px;color:${C.blue}}
  .list{list-style:none;font-size:34px}
  .list li{padding:11px 0 11px 40px;position:relative;color:#dfe3e8}
  .list li:before{content:'';position:absolute;left:0;top:24px;width:16px;height:2px;background:${C.dim}}
  .list.tight li{font-size:30px;padding:8px 0 8px 36px}
  .list li.bad{color:${C.bad}} .list li.ok{color:${C.ok}}
  .row{display:flex;gap:20px;flex-wrap:wrap;margin-top:12px}
  .row.small{gap:26px;justify-content:center}
  .chip{border:1px solid ${C.line};background:${C.card};border-radius:999px;
        padding:12px 28px;font-size:26px;color:${C.dim}}
  .stat{background:${C.card};border:1px solid ${C.line};border-radius:16px;padding:24px 30px;flex:1}
  .stat b{display:block;font-size:38px;color:${C.blue};margin-bottom:8px}
  .stat span{font-size:25px;color:${C.dim}}
  .scar{background:${C.card};border:1px solid ${C.line};border-left:4px solid ${C.bad};
        border-radius:12px;padding:20px 28px;text-align:left}
  .scar b{color:${C.ink}} .scar span{display:block;font-size:24px;color:${C.dim};margin-top:6px}
  .code{background:#000;border:1px solid ${C.line};border-radius:14px;padding:28px 34px;
        font-family:ui-monospace,Menlo,monospace;font-size:27px;line-height:1.65;color:#cfd6dd;white-space:pre}
  .figs{display:flex;gap:26px}
  .figs div{flex:1;background:${C.card};border:1px solid ${C.line};border-radius:16px;padding:30px 26px}
  .figs b{display:block;font-size:74px;font-weight:800;letter-spacing:-.03em;
          font-variant-numeric:tabular-nums;color:${C.blue}}
  .figs span{font-size:24px;color:${C.dim}}
  .cols{display:flex;gap:56px}
  .cols>div{flex:1}
  .colhead{font-size:22px;letter-spacing:.18em;text-transform:uppercase;font-weight:700;margin-bottom:14px}
  .colhead.ok{color:${C.ok}} .colhead.warn{color:${C.warn}}
  .pad{width:100%}
  /* split layout when a scene carries a product shot */
  .split{display:flex;gap:70px;align-items:center;width:100%}
  .split .text{flex:1}
  /* Bounded, because an unbounded still overflows the stage and collides with
     the caption — the frame is 1080 tall and these pages are taller. */
  .split .shot img{border-radius:16px;border:1px solid ${C.line};display:block;
                   max-height:760px;width:auto;object-fit:contain;
                   box-shadow:0 30px 90px rgba(0,0,0,.55)}
  /* the narration, burned in */
  .caption{position:absolute;left:0;right:0;bottom:54px;text-align:center;
           font-size:29px;color:${C.dim};padding:0 160px;line-height:1.45}
`

const page = (s) => {
  const shot = s.shot
    ? `<div class="shot"><img src="${s.shot}" style="width:${s.shotW}px"></div>`
    : ''
  const inner = shot
    ? `<div class="split"><div class="text">${s.body}</div>${shot}</div>`
    : s.body
  return `<!doctype html><meta charset="utf-8"><style>${CSS}</style>
    <div class="stage">${inner}</div>
    ${s.caption ? `<div class="caption">${s.caption}</div>` : ''}`
}

// ── render ──────────────────────────────────────────────────────────────────
rmSync(WORK, { recursive: true, force: true })
mkdirSync(WORK, { recursive: true })

// Product shots come from docs/img, which is regenerated from the live pages.
// Cropped to the top of each page rather than scaled whole: a full-height
// screenshot shrunk to fit 1080 is decoration, and the numbers stop being
// readable at exactly the moment the narration is talking about them.
const CROP = { 'ops.png': 0.60, 'feedback.png': 0.62, 'feedback-form.png': 1 }
for (const f of ['ops.png', 'feedback.png', 'feedback-form.png']) {
  const src = join(ROOT, 'docs', 'img', f)
  const dst = join(WORK, f)
  if (CROP[f] === 1) { execFileSync('cp', [src, dst]); continue }
  execFileSync('ffmpeg', ['-y', '-i', src, '-vf', `crop=iw:ih*${CROP[f]}:0:0`, dst],
    { stdio: 'ignore' })
}
if (process.env.SCAN_PNG && existsSync(process.env.SCAN_PNG)) {
  execFileSync('cp', [process.env.SCAN_PNG, join(WORK, 'scan.png')])
}

const timeline = []
let at = 0
SCENES.forEach((s, i) => {
  const html = join(WORK, `${String(i).padStart(2, '0')}-${s.id}.html`)
  const png = join(WORK, `${String(i).padStart(2, '0')}-${s.id}.png`)
  writeFileSync(html, page(s))
  execFileSync(CHROME, ['--headless', '--disable-gpu', '--hide-scrollbars',
    '--allow-file-access-from-files', '--virtual-time-budget=2000',
    `--window-size=${W},${H}`, `--screenshot=${png}`, `file://${html}`],
    { stdio: 'ignore' })
  timeline.push({ id: s.id, start: Number(at.toFixed(2)), secs: s.secs, caption: s.caption })
  at += s.secs - FADE
  console.log(`  rendered ${s.id} (${s.secs}s)`)
})

writeFileSync(join(HERE, 'scenes.json'),
  JSON.stringify({ fps: FPS, width: W, height: H, total: Number((at + FADE).toFixed(2)), scenes: timeline }, null, 2) + '\n')

// ── assemble ────────────────────────────────────────────────────────────────
// Each still is held for its own duration, then crossfaded into the next. The
// fade overlaps, so total run time is sum(secs) - fade * (n - 1).
const inputs = []
SCENES.forEach((s, i) => {
  inputs.push('-loop', '1', '-t', String(s.secs),
    '-i', join(WORK, `${String(i).padStart(2, '0')}-${s.id}.png`))
})

let filter = ''
let prev = '0:v'
let offset = 0
SCENES.forEach((s, i) => {
  if (i === 0) { offset = s.secs - FADE; return }
  const out = i === SCENES.length - 1 ? 'v' : `x${i}`
  filter += `[${prev}][${i}:v]xfade=transition=fade:duration=${FADE}:offset=${offset.toFixed(2)}[${out}];`
  prev = out
  offset += s.secs - FADE
})
filter = filter.replace(/;$/, '')

const out = join(HERE, 'buildathon-agent.mp4')
execFileSync('ffmpeg', ['-y', ...inputs,
  '-filter_complex', filter, '-map', '[v]',
  '-r', String(FPS), '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-crf', '20',
  '-movflags', '+faststart', out], { stdio: ['ignore', 'ignore', 'pipe'] })

console.log(`\n${out}`)
console.log(execFileSync('ffprobe', ['-v', 'error', '-show_entries',
  'format=duration,size:stream=width,height', '-of', 'default=noprint_wrappers=1', out],
  { encoding: 'utf8' }))
