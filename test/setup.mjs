// Loaded by the test runner before any test file (see the `test` script).
//
// Points the config loader at the EXAMPLE config. hackathon.config.js belongs
// to whoever is running an event and is gitignored, so a suite that reads it
// goes red the moment somebody clones the repository — which teaches a new
// contributor that red is normal, and buries a real failure among fourteen
// fake ones.
//
// It lives here rather than in each test file because it was in each test file,
// and one of them did not have it. A default that has to be remembered per file
// is a default that will be missed.
process.env.HACKATHON_CONFIG ||= 'hackathon.config.example.js'
