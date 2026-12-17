// Client IP handling. Only the one header the platform sets is trusted
// (CLIENT_IP_HEADER, e.g. x-real-ip on Vercel); otherwise the socket address.
// IPs are never stored or logged raw: only keyed hashes.
import { isIP } from 'node:net';
import { hmac } from './crypto.js';

/** @param {import('express').Request} req @param {string|null} header */
export function clientIp(req, header) {
  if (header) {
    const raw = req.headers[header];
    const first = (Array.isArray(raw) ? raw[0] : raw)?.split(',')[0]?.trim();
    if (first && isIP(first)) return first;
  }
  return req.socket.remoteAddress ?? '0.0.0.0';
}

/**
 * IPv4 as is; IPv6 reduced to its /64 (one household or phone usually owns a
 * whole /64, so per-address limits would be trivial to dodge).
 * @param {string} ip
 */
export function normalizeIp(ip) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  if (isIP(ip) !== 6) return ip;
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const full = ip.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
  return `${full.slice(0, 4).map((x) => x.padStart(4, '0')).join(':')}::/64`;
}

/** Short keyed hash used in rate-limit keys and logs. @param {Buffer} key @param {string} ip */
export function ipTag(key, ip) {
  return hmac(key, `utt:ip:v1:${normalizeIp(ip)}`).subarray(0, 16).toString('base64url');
}

/** 32-byte keyed hash stored with a gift for 30 days (abuse handling). @param {Buffer} key @param {string} ip */
export function abuseRef(key, ip) {
  return hmac(key, `utt:abuse:v1:${normalizeIp(ip)}`);
}
