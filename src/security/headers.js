// Security headers on every response. See docs/phase-1/01-ARCHITECTURE.md §11.

export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

/** @param {{ isProd: boolean, secureCookies: boolean }} config */
export function securityHeaders(config) {
  const csp = config.secureCookies ? `${CSP}; upgrade-insecure-requests` : CSP;
  return (/** @type {import('express').Request} */ _req, /** @type {import('express').Response} */ res, /** @type {() => void} */ next) => {
    res.setHeader('Content-Security-Policy', csp);
    if (config.secureCookies) res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  };
}

/**
 * Owner, recovery and key pages: never cached, never indexed, and no referrer
 * sent to any other site. ("same-origin" rather than "no-referrer": with
 * no-referrer, browsers send "Origin: null" on this site's own form posts,
 * which the CSRF Origin check would rightly refuse.)
 */
export function privatePage(/** @type {import('express').Response} */ res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
}
