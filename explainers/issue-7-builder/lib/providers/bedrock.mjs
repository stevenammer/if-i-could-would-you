// Bedrock Claude through the vendored See it. Spec it. Send it. Converse adapter (Apache-2.0, see VENDORED.md).
// Credentials come only from env (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN, AWS_REGION).
import { bedrockConverse } from '../vendor/sss-bedrock.js';
import { ProviderError } from './errors.mjs';

export function bedrockProvider({ env = process.env, converse = null } = {}) {
  const region = env.AWS_REGION || env.AWS_DEFAULT_REGION || 'us-east-1';
  const credentials = { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, sessionToken: env.AWS_SESSION_TOKEN };
  return {
    name: 'bedrock',
    async call(request) {
      if (!credentials.accessKeyId || !credentials.secretAccessKey) throw new ProviderError(403, 'AccessDeniedException: no AWS credentials configured', { sent: false });
      const client = converse || bedrockConverse({ region, modelId: request.model, credentials, timeoutMs: request.timeoutMs });
      let out;
      try {
        out = await client.chat({ model: request.model, max_tokens: request.maxOutputTokens, signal: request.signal,
          messages: [{ role: 'system', content: request.system }, { role: 'user', content: request.json ? `${request.user}\n\nReply with JSON only.` : request.user }] });
      } catch (error) {
        const m = String(error?.message || '').match(/provider HTTP (\d{3})(?::\s*(.*))?/);
        if (m) throw new ProviderError(Number(m[1]), m[2] || `HTTP ${m[1]}`);
        throw new ProviderError(0, error?.name === 'AbortError' || error?.name === 'TimeoutError' ? 'timeout' : 'network');
      }
      const choice = out.choices?.[0] || {};
      const text = choice.message?.content || '';
      // Bedrock usage mapped onto Gemini's names so settlement is one function.
      const usage = { promptTokenCount: out.usage?.prompt_tokens || 0, candidatesTokenCount: out.usage?.completion_tokens || 0, thoughtsTokenCount: 0 };
      if (choice.finish_reason === 'length') return { kind: 'max_tokens', text, usage };
      if (!text.trim()) return { kind: 'block_output', text: '', usage };
      let json;
      if (request.json) { const s = text.indexOf('{'); const e = text.lastIndexOf('}'); try { json = JSON.parse(text.slice(s, e + 1)); } catch { json = undefined; } }
      return { kind: 'ok', text, json, usage, requestId: out.id || null };
    },
  };
}
