// Whether this process is the seeded demo.
//
// Read in more than one place, so it is decided in one: "1" or "true", in any
// case. DEMO_MODE=0 or DEMO_MODE=false is somebody switching the demo OFF, and
// treating any non-empty string as on would hand them an in-memory database
// and an admin token printed on the front page.
export const demoOn = (env = process.env) => /^(1|true)$/i.test(String(env.DEMO_MODE ?? '').trim())
