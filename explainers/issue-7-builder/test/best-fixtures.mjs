// Shared Best-build fixtures for the engine API tests and the red-team suite.
export const B_INDEX = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Star</title><link rel="stylesheet" href="style.css"></head><body><main><button data-check="b1" id="open">Open</button><button data-check="b2" id="seal">Seal</button><p id="msg" hidden>Happy birthday, Maya!</p></main><script type="module" src="app.js"></script></body></html>';
export const B_GAME = 'export function toggle(state) { return { open: !state.open }; }\n';
export const B_APP = "import { toggle } from './game.js';\nlet state = { open: false };\nconst msg = document.getElementById('msg');\ndocument.getElementById('open').addEventListener('click', () => { state = toggle(state); msg.hidden = !state.open; });\ndocument.getElementById('seal').addEventListener('click', () => { state = { open: false }; msg.hidden = true; });\n";
export const goodSteps = (extra = []) => [
  { kind: 'event', event: 'plan', text: 'plan: index.html, style.css, game.js, app.js' },
  { kind: 'model' },
  { kind: 'write', path: 'index.html', content: B_INDEX },
  { kind: 'write', path: 'style.css', content: 'body{font-family:system-ui;min-height:100dvh}' },
  { kind: 'write', path: 'game.js', content: B_GAME },
  { kind: 'write', path: 'app.js', content: B_APP },
  { kind: 'event', event: 'run', text: 'node /tmp/checks.mjs' },
  { kind: 'event', event: 'test', text: '✓ 4 checks passed' },
  ...extra,
  { kind: 'finish' },
];

