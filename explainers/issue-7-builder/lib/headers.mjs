// Security headers for the builder's pages. The CSP's frame-src names the gift site (round 8: without it, previews
// go blank on a deploy preview). build.mjs writes the same values into dist/_headers from the GIFT_ORIGIN env var.
//
// Permissions-Policy is per surface (expanded Dec 13 redteam F3: mic/camera/geo alone left
// display-capture, clipboard, sensors, wake lock and friends to default allowlists, which a
// direct visit to a raw gift URL does not have). Builder pages run the composer's Talk dictation
// (SpeechRecognition) and copy-link buttons, so microphone and clipboard-write are allowed for
// this origin only: (self) never delegates to the cross-origin gift frame (which also carries no
// allow attribute and a sandbox without microphone). Every non-page surface (the API, downloads,
// the gift wrapper and raw gift) uses the denied policy instead. Unknown feature names are
// ignored by browsers, so the long list is safe on older engines.
export const BUILDER_PERMISSIONS_POLICY = 'accelerometer=(), ambient-light-sensor=(), autoplay=(), battery=(), bluetooth=(), camera=(), clipboard-read=(), clipboard-write=(self), display-capture=(), encrypted-media=(), fullscreen=(), geolocation=(), gyroscope=(), hid=(), idle-detection=(), keyboard-map=(), local-fonts=(), magnetometer=(), microphone=(self), midi=(), payment=(), picture-in-picture=(), pointer-lock=(), publickey-credentials-create=(), publickey-credentials-get=(), screen-wake-lock=(), serial=(), speaker-selection=(), usb=(), web-share=(), window-management=(), xr-spatial-tracking=()';
export const DENIED_PERMISSIONS_POLICY = 'accelerometer=(), ambient-light-sensor=(), autoplay=(), battery=(), bluetooth=(), camera=(), clipboard-read=(), clipboard-write=(), display-capture=(), encrypted-media=(), fullscreen=(), geolocation=(), gyroscope=(), hid=(), idle-detection=(), keyboard-map=(), local-fonts=(), magnetometer=(), microphone=(), midi=(), payment=(), picture-in-picture=(), pointer-lock=(), publickey-credentials-create=(), publickey-credentials-get=(), screen-wake-lock=(), serial=(), speaker-selection=(), usb=(), web-share=(), window-management=(), xr-spatial-tracking=()';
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
