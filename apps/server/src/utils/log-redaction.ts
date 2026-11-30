/**
 * A word as the router and the query parser accept it: each character either as is or percent-encoded, so `%64ownload`
 * reaches the same route as `download` and has to be caught the same way.
 */
function anySpelling(word: string): string {
  return [...word]
    .map((char) => `(?:${char.replace(/[-/]/g, '\\$&')}|%${char.charCodeAt(0).toString(16).padStart(2, '0')})`)
    .join('');
}

// A ticket or token query parameter: download tickets, console tickets, setup tokens and so on. The router starts the
// query at `#` as well as `?`, which a client other than a browser can send.
const SECRET_QUERY = new RegExp(`([?&#](?:${anySpelling('ticket')}|${anySpelling('token')})=)[^&#\\s"\\\\]*`, 'gi');
// The download ticket that status and cancel requests carry in the path. The whole route prefix is matched so that a
// query value which merely contains "download-ticket/" is left alone. The instance ID is anything up to the next slash,
// empty or escaped in the log line included: the router accepts all of these, and the ticket stays valid after the
// handler answers 404.
const TICKET_PATH = new RegExp(
  `(/${anySpelling('api')}/${anySpelling('instances')}/[^/]*/${anySpelling('files')}/${anySpelling('download-ticket')}/)[^/?#\\s"\\\\]+`,
  'gi',
);

/**
 * Removes tickets and tokens from a log line just before it is written. Every log call passes through it, Fastify's own
 * "route not found" message and plugins' messages included, so no caller has to remember to redact a URL itself.
 */
export function redactLogLine(line: string): string {
  return line.replace(SECRET_QUERY, '$1[redacted]').replace(TICKET_PATH, '$1[redacted]');
}
