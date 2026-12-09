// The provider ladder (plan section 00, 6.9): Vertex first, Bedrock second, otherwise rest. A 403 falls to the next
// rung. Every rung runs behind the same call() interface; PROVIDER=fake puts the fake behind every rung.
import { createFakeProvider } from './fake.mjs';
import { vertexProvider } from './vertex.mjs';
import { bedrockProvider } from './bedrock.mjs';

export const MODELS = Object.freeze({
  vertex: { fast: 'gemini-3.8-flash', moderation: 'gemini-3.5-flash-lite' },
  bedrock: { best: 'us.anthropic.claude-sonnet-4-6', moderation: 'us.anthropic.claude-haiku-4-5-20251001-v1:0' },
});

// Which rungs serve a call, in order, and at which price row (caps.mjs PRICES).
export function ladderFor(call, tier = 'fast') {
  if (call === 'moderation') {
    return [
      { rung: 'vertex', model: MODELS.vertex.moderation, price: 'moderation' },
      { rung: 'bedrock', model: MODELS.bedrock.moderation, price: 'moderation' },
    ];
  }
  // CONTRACT v5: the one image read goes only to the rung that takes images inline.
  if (call === 'import_vision') return [{ rung: 'vertex', model: MODELS.vertex.fast, price: 'flash' }];
  if (call === 'spec_turn') {
    return [
      { rung: 'vertex', model: MODELS.vertex.fast, price: 'flash' },
      { rung: 'bedrock', model: MODELS.bedrock.best, price: 'sonnet' },
    ];
  }
  if (tier === 'best') {
    return [
      { rung: 'bedrock', model: MODELS.bedrock.best, price: 'sonnet' },
      { rung: 'vertex', model: MODELS.vertex.fast, price: 'flash' },
    ];
  }
  return [
    { rung: 'vertex', model: MODELS.vertex.fast, price: 'flash' },
    { rung: 'bedrock', model: MODELS.bedrock.best, price: 'sonnet' },
  ];
}

export function createProviders(env = process.env, { now } = {}) {
  if ((env.PROVIDER || '').toLowerCase() === 'fake') {
    const fake = createFakeProvider({ scriptPath: env.FAKE_SCRIPT, logPath: env.FAKE_CALL_LOG, now });
    return { vertex: fake, bedrock: fake, fake: true };
  }
  return { vertex: vertexProvider({ apiKey: env.VERTEX_API_KEY }), bedrock: bedrockProvider({ env }), fake: false };
}
