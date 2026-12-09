// Security headers for the builder's pages. The CSP's frame-src names the gift site (round 8: without it, previews
// go blank on a deploy preview). build.mjs writes the same values into dist/_headers from the GIFT_ORIGIN env var.
export function builderCsp({ giftOrigin }) {
  return [
    "default-src 'self'",
    "script-src 'self' https://challenges.cloudflare.com",
    `frame-src ${giftOrigin} https://challenges.cloudflare.com`,
    "connect-src 'self'",
    "img-src 'self' data:",
    "style-src 'self'",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function builderHeaders({ giftOrigin }) {
  return {
    'content-security-policy': builderCsp({ giftOrigin }),
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    'cross-origin-opener-policy': 'same-origin',
  };
}
