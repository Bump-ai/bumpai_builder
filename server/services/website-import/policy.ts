import { isIP } from 'node:net';

export class WebsiteImportError extends Error {
  constructor(public code: string, message: string) { super(message); this.name = 'WebsiteImportError'; }
}
export const LIMITS = Object.freeze({ pages: 5, candidates: 50, sitemaps: 3, requests: 40, bytes: 12 * 1024 * 1024, assets: 15, deadlineMs: 120_000 });
export function websiteUrl(raw: string, origin?: string): URL {
  if (typeof raw !== 'string' || raw.length > 2048 || /[\x00-\x20\x7f\\]/.test(raw)) throw new WebsiteImportError('URL', 'Enter a public HTTPS website URL.');
  let url: URL;
  try { url = new URL(raw); } catch { throw new WebsiteImportError('URL', 'Enter a valid website URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || isIP(url.hostname.replace(/^\[|\]$/g, '')) || !url.hostname.includes('.') || url.hostname.endsWith('.')) throw new WebsiteImportError('URL', 'Use a public HTTPS hostname on its default port, without credentials.');
  url.hash = '';
  if (origin && url.origin !== origin) throw new WebsiteImportError('ORIGIN', `This address leads outside the approved website (${url.origin}). Enter the destination separately to review it.`);
  if (url.search) throw new WebsiteImportError('QUERY', 'URLs containing query parameters are not supported for website imports.');
  let decoded: string;
  try { decoded = decodeURIComponent(url.pathname).normalize('NFKC'); } catch { throw new WebsiteImportError('URL', 'The URL contains invalid encoding.'); }
  if (/%|\\|[\x00-\x20\x7f]|[?#]/.test(decoded) || /%(?:2f|5c|2e)/i.test(url.pathname) || /\/\.{1,2}(?:\/|$)/.test(raw)) throw new WebsiteImportError('URL', 'The URL contains ambiguous path encoding.');
  const action = /^(?:log[-_]?in|log[-_]?out|sign[-_]?in|sign[-_]?out|sign[-_]?up|register|oauth|auth|account|settings|admin|checkout|payment|billing|orders?|unsubscribe|subscribe|confirm|delete|remove|cancel|activate|reset[-_]?password|verify[-_]?email|callback|api|graphql|webhooks?|session)$/i;
  if (decoded.split('/').some(segment => action.test(segment))) throw new WebsiteImportError('ACTION', 'Account, form-action and transaction URLs are excluded from website imports.');
  return url;
}
export function challengeDetected(body: string, headers: Record<string, unknown> = {}): boolean {
  if (String(headers['cf-mitigated'] || '').toLowerCase() === 'challenge') return true;
  // Match challenge pages, not ordinary sites that merely embed a contact-form CAPTCHA.
  return /\/cdn-cgi\/challenge-platform\//i.test(body) || /<title[^>]*>\s*(?:just a moment|attention required|access denied|verify you are human|security check)/i.test(body) ||
    /our systems have detected unusual traffic|to continue, please type the characters|checking your browser before accessing|verify (?:that )?you (?:are|are a) human|enable javascript and cookies to continue/i.test(body) ||
    /(?:g-recaptcha|h-captcha|cf-turnstile)/i.test(body) && /<title[^>]*>[^<]*(?:captcha|verification|challenge)/i.test(body);
}

type RobotsRule = { allow: boolean; path: string };
/** RFC 9309 grouping, longest match and allow-on-tie. No discovery from disallow rules. */
export function parseRobots(text: string) {
  const groups: { agents: string[]; rules: RobotsRule[] }[] = [];
  const sitemaps: string[] = [];
  let group: typeof groups[number] | undefined, hasRules = false;
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const pair = /^\s*([^:#]+):\s*(.*?)\s*(?:#.*)?$/.exec(line);
    if (!pair) continue;
    const key = pair[1].trim().toLowerCase(), value = pair[2];
    if (key === 'user-agent') {
      if (!group || hasRules) { group = { agents: [], rules: [] }; groups.push(group); hasRules = false; }
      group.agents.push(value.toLowerCase());
    } else if (key === 'sitemap') sitemaps.push(value);
    else if (group && (key === 'allow' || key === 'disallow')) {
      hasRules = true;
      if (value.startsWith('/')) {
        if (value.length > 2048) throw new WebsiteImportError('ROBOTS', 'The website has unsupported robots rules. Import stopped.');
        group.rules.push({ allow: key === 'allow', path: value });
      }
    }
  }
  const specific = groups.filter(g => g.agents.includes('bumpai-importer'));
  const rules = (specific.length ? specific : groups.filter(g => g.agents.includes('*'))).flatMap(g => g.rules);
  return { rules, sitemaps: sitemaps.slice(0, 3) };
}
function robotsPath(value: string) {
  return encodeURI(value).replace(/%25([0-9a-f]{2})/gi, '%$1').replace(/%([0-9a-f]{2})/gi, (encoded, hex: string) => {
    const ch = String.fromCharCode(parseInt(hex, 16));
    return /[a-z0-9._~-]/i.test(ch) ? ch : encoded.toUpperCase();
  });
}
function wildcardMatch(pattern: string, value: string): boolean {
  let p = 0, v = 0, star = -1, mark = 0;
  while (v < value.length) {
    if (pattern[p] === value[v]) { p++; v++; }
    else if (pattern[p] === '*') { star = p++; mark = v; }
    else if (star >= 0) { p = star + 1; v = ++mark; }
    else return false;
  }
  while (pattern[p] === '*') p++;
  return p === pattern.length;
}
export function robotsAllows(rules: RobotsRule[], pathname: string) {
  let best = -1, allowed = true;
  for (const rule of rules) {
    const value = robotsPath(rule.path);
    const end = value.endsWith('$');
    if (!wildcardMatch(end ? value.slice(0, -1) : value + '*', robotsPath(pathname))) continue;
    const length = Buffer.byteLength(value.replace(/\*/g, '').replace(/\$$/, '').replace(/%[0-9A-F]{2}/g, 'x'));
    if (length > best || length === best && rule.allow) { best = length; allowed = rule.allow; }
  }
  return allowed;
}
