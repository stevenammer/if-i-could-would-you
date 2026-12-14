// Plan 6.6 as data: the money caps and the one per-call limits table. All money is integer micros (USD x 1,000,000).
// Identity residual (redteam B1, accepted architecture): the person cap keys on
// the visitor cookie, so it is $5 per browser profile, ever - clearing cookies
// mints a new visitor. There is deliberately no account/identity system. The
// bounds that hold against identity cycling are the network cap (reader- and
// site-paid alike), the $20 Eastern-day cap and the $100 total cap; the worst
// case is denial-of-wallet against those, never spend past them.
export const CAPS = Object.freeze({
  total: 100_000_000,   // $100 for the whole run
  day: 20_000_000,      // $20 per Eastern day
  network: 10_000_000,  // $10 per network per Eastern day, every payer
  person: 5_000_000,    // $5 per person (browser cookie), ever, reader-paid only
  freeRecoveries: 3,    // free automatic recoveries per visitor, ever
  hourlyBuildsSite: 60,
  hourlyBuilds48: 20,
});

const KB = 1024;
// Padded prices in micros per token (above list, so rounding never under-reserves; plan 6.20).
export const PRICES = Object.freeze({
  flash: { input: 1.0, output: 6.0, cached: 0.25 }, // gemini-3.8-flash intro price, padded (Issue 4's padding); cached input
                                               // (implicit context caching) padded to a quarter of the padded input price
  flash2027: { input: 1.5, output: 7.5 },      // standard 3.8 Flash price from Jan 1, 2027 (the site rests Dec 29)
  sonnet: { input: 3.3, output: 16.5 },        // us.anthropic.claude-sonnet-4-6 on Bedrock ($3/$15 list), padded 10%
  moderation: { input: 1.1, output: 5.5 },     // the dearer moderation rung (Haiku 4.5 on Bedrock, $1/$5 list), padded
});

// The only source of truth for per-call limits (plan 6.6, round 7 and round 10 timeouts).
export const LIMITS = Object.freeze({
  spec_turn: Object.freeze({
    fast: { maxInputBytes: 24 * KB, maxOutputTokens: 4096, timeoutMs: 90_000, price: 'flash' },
    best: { maxInputBytes: 24 * KB, maxOutputTokens: 4096, timeoutMs: 90_000, price: 'flash' },
  }),
  build: Object.freeze({
    fast: { maxInputBytes: 24 * KB, maxOutputTokens: 16_384, timeoutMs: 180_000, price: 'flash' },
    best: { maxInputBytes: 24 * KB, maxOutputTokens: 32_768, timeoutMs: 180_000, price: 'sonnet' },
  }),
  fix: Object.freeze({
    fast: { maxInputBytes: 96 * KB, maxOutputTokens: 16_384, timeoutMs: 180_000, price: 'flash' },
    best: { maxInputBytes: 96 * KB, maxOutputTokens: 32_768, timeoutMs: 180_000, price: 'sonnet' },
  }),
  moderation: Object.freeze({
    fast: { maxInputBytes: 96 * KB, maxOutputTokens: 128, timeoutMs: 45_000, price: 'moderation' },
    best: { maxInputBytes: 96 * KB, maxOutputTokens: 128, timeoutMs: 45_000, price: 'moderation' },
  }),
  // CONTRACT v4 section 2: the See helper and the Spec revise pass. Both reserve at their full input size.
  see_assist: Object.freeze({
    fast: { maxInputBytes: 24 * KB, maxOutputTokens: 512, timeoutMs: 60_000, price: 'flash' },
    best: { maxInputBytes: 24 * KB, maxOutputTokens: 512, timeoutMs: 60_000, price: 'flash' },
  }),
  spec_revise: Object.freeze({
    fast: { maxInputBytes: 48 * KB, maxOutputTokens: 4096, timeoutMs: 90_000, price: 'flash' },
    best: { maxInputBytes: 48 * KB, maxOutputTokens: 4096, timeoutMs: 90_000, price: 'flash' },
  }),
  // CONTRACT v5 section 3: one assessment of everything the reader brought, and one vision read per image. Both See.
  import_assess: Object.freeze({
    fast: { maxInputBytes: 110 * KB, maxOutputTokens: 2048, timeoutMs: 90_000, price: 'flash' },
    best: { maxInputBytes: 110 * KB, maxOutputTokens: 2048, timeoutMs: 90_000, price: 'flash' },
  }),
  // Reserve basis is prompt bytes + estimated image tokens (tile estimate in jobs.mjs),
  // not the image file size: 32 KB of input-token room covers a ~12k-pixel-square image
  // at 258 tokens per 768px tile. Larger estimates are refused before any reserve.
  import_vision: Object.freeze({
    fast: { maxInputBytes: 32 * KB, maxOutputTokens: 1024, timeoutMs: 20_000, price: 'flash' },
    best: { maxInputBytes: 32 * KB, maxOutputTokens: 1024, timeoutMs: 20_000, price: 'flash' },
  }),
  // The Vision Quest coach (Issue 4's interview, ported): one conversation turn, and the one extraction call
  // that turns the transcript into the three See answers. Both See, both at the helper's prices.
  quest_coach: Object.freeze({
    fast: { maxInputBytes: 32 * KB, maxOutputTokens: 512, timeoutMs: 60_000, price: 'flash' },
    best: { maxInputBytes: 32 * KB, maxOutputTokens: 512, timeoutMs: 60_000, price: 'flash' },
  }),
  quest_extract: Object.freeze({
    fast: { maxInputBytes: 32 * KB, maxOutputTokens: 1024, timeoutMs: 60_000, price: 'flash' },
    best: { maxInputBytes: 32 * KB, maxOutputTokens: 1024, timeoutMs: 60_000, price: 'flash' },
  }),
  // Spend/Build discussion replies (Dec 11): one grounded answer in the thread, same bounds
  // as a Spec coach turn. Attributed to Send; the person/total/day/network caps decide.
  discuss: Object.freeze({
    fast: { maxInputBytes: 24 * KB, maxOutputTokens: 4096, timeoutMs: 90_000, price: 'flash' },
    best: { maxInputBytes: 24 * KB, maxOutputTokens: 4096, timeoutMs: 90_000, price: 'flash' },
  }),
  // A search is a flat SEARCH_MICROS per query (no tokens); the row only carries its 10 s timeout.
  search: Object.freeze({
    fast: { maxInputBytes: 200, maxOutputTokens: 0, timeoutMs: 10_000, price: 'flash' },
    best: { maxInputBytes: 200, maxOutputTokens: 0, timeoutMs: 10_000, price: 'flash' },
  }),
});
export const MAX_GIFT_BYTES = 64 * KB;
export const RESERVE_EXPIRY_MS = 3 * 60_000;
// A started reservation whose worker died settles at its reserve after this grace (the longest
// provider timeout anywhere is 180 s, so no live call can still be running): pending money
// becomes settled truth instead of leaking against every cap forever. It is not released to
// zero - the provider may have billed it, and releasing would let true spend pass the caps.
export const ORPHAN_GRACE_MS = 30 * 60_000;

export function limitFor(call, tier = 'fast') {
  const row = LIMITS[call];
  if (!row) throw new RangeError(`unknown call ${call}`);
  const limit = row[tier];
  if (!limit) throw new RangeError(`unknown tier ${tier}`);
  return limit;
}

// Worst case: every input byte as a token at the padded input price, plus twice the output limit
// (thinking can overshoot maxOutputTokens) at the padded output price.
export function reserveMicros({ call, tier = 'fast', inputBytes = 0, price } = {}) {
  const limit = limitFor(call, tier);
  const bytes = Math.max(0, Math.ceil(Number(inputBytes) || 0));
  if (bytes > limit.maxInputBytes) throw new RangeError(`input over ${limit.maxInputBytes} bytes for ${call}`);
  const p = PRICES[price || limit.price];
  return Math.ceil(bytes * p.input + 2 * limit.maxOutputTokens * p.output);
}

// What the reader sees before approving ("up to"): one output limit at list-ish prices, never the 2x reserve.
export function expectedMicros({ call, tier = 'fast', inputBytes = 0, price } = {}) {
  const limit = limitFor(call, tier);
  const p = PRICES[price || limit.price];
  return Math.ceil(Math.min(inputBytes, limit.maxInputBytes) * p.input + limit.maxOutputTokens * p.output);
}

// Actual cost from Gemini-named usage (Bedrock usage is mapped to the same names by its adapter).
// Cached prompt tokens are a subset of promptTokenCount and price at the padded cached rate where
// the table defines one (flash), exactly as the gateway's meterMicros does; a price row with no
// cached rate claims no discount (cached input prices as input), so nothing is undercharged on a
// rate we have not verified. The cached count is clamped to the prompt count.
export function usageMicros(usage = {}, priceName = 'flash') {
  const p = PRICES[priceName];
  const input = Math.max(0, Number(usage.promptTokenCount) || 0);
  const cached = Math.min(input, Math.max(0, Number(usage.cachedContentTokenCount) || 0));
  const output = Math.max(0, (Number(usage.candidatesTokenCount) || 0) + (Number(usage.thoughtsTokenCount) || 0));
  return Math.ceil((input - cached) * p.input + cached * (p.cached ?? p.input) + output * p.output);
}

// The agent engine ("Best", CONTRACT v3): the most one agent build may spend, metered call by call by the gateway.
export const AGENT = Object.freeze({
  maxMicros: 1_000_000,       // $1.00 per agent build, shown to the reader as "up to"
  expectedMicros: 300_000,    // a typical small build, for the approve screen
  maxCalls: 30,               // model calls per run (the iteration cap, enforced outside the agent)
  maxOutputTokens: 8192,      // per call
  maxRequestBytes: 2 * 1024 * 1024,
  price: 'flash',
});

// CONTRACT v4: stage budgets. See and Spec have a per-project cap set by the site; Send has none, because each turn
// carries the reader's own budget (TURN_BUDGET). Every amount still goes through the ledger's own caps afterwards.
export const STAGE_CAPS = Object.freeze({ see: 250_000, spec: 1_000_000 });
export const SEARCH_MICROS = 2_000;
export const STAGE_LIMITS = Object.freeze({ searchesPerStage: 3, resultsPerSearch: 5, seeAssists: 3, feedbackRounds: 3, revises: 3, sendTurns: 20, assessments: 5, questCoachTurns: 20, discussTurns: 20 });

// CONTRACT v5 section 2: what a reader can bring. Text limits count extracted text (UTF-8 bytes), not file size.
// File parsing is hostile input: these bounds are enforced here, not left to a library's defaults.
export const IMPORT_LIMITS = Object.freeze({
  maxImports: 10,
  maxTotalBytes: 102_400,
  maxFileBytes: 6 * 1024 * 1024, // CONTRACT_HOSTING section 4: Netlify refuses request bodies over about 6 MB
  zipMaxUncompressedBytes: 50 * 1024 * 1024,
  zipMaxEntries: 1000,
  parseTimeoutMs: 15_000,
  parseMemoryMb: 256,
  maxConversations: 500,
  // Chat-export conversations waiting for the reader's pick: total stored text across all of
  // them, so a small highly-compressible export cannot park tens of MB of rows (redteam D1).
  // Picking deletes the pending rows; the purge deletes any left after a day.
  maxPendingBytes: 2 * 1024 * 1024,
  sourceMax: 40,
});

export function stageCap(stage, env = {}) {
  const override = stage === 'see' ? env.STAGE_CAP_SEE_MICROS : stage === 'spec' ? env.STAGE_CAP_SPEC_MICROS : undefined;
  const n = Number(override);
  if (override !== undefined && override !== '' && Number.isFinite(n) && n >= 0) return Math.floor(n);
  return STAGE_CAPS[stage] ?? null;
}

// Per-turn budget bounds for the Send page. Fast's floor is one first-rung try at its biggest input, so a budget can
// always cover the first call; Best's is the agent run's own cap (the gateway enforces it).
export const TURN_BUDGET = Object.freeze({
  fast: { minMicros: (operation) => reserveMicros({ call: operation === 'fix' ? 'fix' : 'build', tier: 'fast', inputBytes: limitFor(operation === 'fix' ? 'fix' : 'build', 'fast').maxInputBytes }), maxMicros: 1_000_000 },
  best: { minMicros: () => 100_000, maxMicros: AGENT.maxMicros },
});
