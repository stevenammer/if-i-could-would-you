// ENGINE=opencode (CONTRACT_BAKEOFF section 1): the same adapter, sandbox, gateway, limits, bundle rules and fix round
// as OpenHands; only the image and its command differ. The image is built from lib/engine/opencode/Dockerfile and
// tagged i7-opencode:<OpenCode version>; OPENCODE_IMAGE overrides it.
import { runEngineContainer } from './openhands.mjs';

export const OPENCODE_VERSION = '1.19.5';
export const OPENCODE_IMAGE = `i7-opencode:${OPENCODE_VERSION}`;
export const OPENCODE_COMMAND = Object.freeze(['node', '/driver/oc-driver.mjs']);

export function runOpenCode(opts) {
  return runEngineContainer({ ...opts, image: opts.ctx.env?.OPENCODE_IMAGE || OPENCODE_IMAGE, command: [...OPENCODE_COMMAND] });
}
