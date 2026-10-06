// Vercel adapter. One function for every route, because the Hobby plan allows
// twelve and a file per endpoint hits that ceiling immediately.
import { handle } from '../lib/http/app.js'
export const config = { runtime: 'nodejs' }
export default (request) => handle(request)
