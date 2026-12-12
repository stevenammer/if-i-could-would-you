// Security headers for the builder's pages. The CSP's frame-src names the gift site (round 8: without it, previews
// go blank on a deploy preview). build.mjs writes the same values into dist/_headers from the GIFT_ORIGIN env var.
//
// Permissions-Policy is per surface. Builder pages run the composer's Talk dictation
// (SpeechRecognition), so microphone is allowed for this origin only: (self) never delegates to
// the cross-origin gift frame (which also carries no allow attribute and a sandbox without
// microphone), and camera/geolocation stay denied everywhere. Every non-page surface (the API,
// downloads, the gift wrapper and raw gift) uses the denied policy instead.
export const BUILDER_PERMISSIONS_POLICY = 'camera=(), microphone=(self), geolocation=()';
export const DENIED_PERMISSIONS_POLICY = 'geolocation=(), camera=(), microphone=()';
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
    'permissions-policy': BUILDER_PERMISSIONS_POLICY,
    'cross-origin-opener-policy': 'same-origin',
  };
}
