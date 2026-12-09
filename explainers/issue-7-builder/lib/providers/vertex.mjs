// Vertex Gemini on the global endpoint (the Issue 4 Context Vision Quest call shape), with the plan's request rules:
// explicit safetySettings at BLOCK_MEDIUM_AND_ABOVE, thinkingLevel, maxOutputTokens, JSON mode for spec turns and
// moderation, no sampling knobs, no hidden SDK retries (plain fetch). The key comes only from env.
import { ProviderError } from './errors.mjs';

const SAFETY = ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_SEXUALLY_EXPLICIT', 'HARM_CATEGORY_DANGEROUS_CONTENT']
  .map((category) => ({ category, threshold: 'BLOCK_MEDIUM_AND_ABOVE' }));

export function vertexProvider({ apiKey = process.env.VERTEX_API_KEY, fetchImpl = fetch } = {}) {
  return {
    name: 'vertex',
    async call(request) {
      if (!apiKey) throw new ProviderError(403, 'PERMISSION_DENIED: no Vertex key configured', { sent: false });
      const generationConfig = {
        maxOutputTokens: request.maxOutputTokens,
        thinkingConfig: { thinkingLevel: request.call === 'build' || request.call === 'fix' ? 'MEDIUM' : request.call === 'moderation' ? 'MINIMAL' : 'LOW' },
      };
      if (request.json) generationConfig.responseMimeType = 'application/json';
      if (request.schema) generationConfig.responseSchema = request.schema;
      let response;
      try {
        response = await fetchImpl(`https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(request.model)}:generateContent`, {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({ systemInstruction: { parts: [{ text: request.system }] }, contents: [{ role: 'user', parts: [{ text: request.user }, ...(request.image ? [{ inlineData: { mimeType: request.image.mime, data: request.image.base64 } }] : [])] }], generationConfig, safetySettings: SAFETY }),
          signal: request.signal,
        });
      } catch (error) {
        throw new ProviderError(0, error?.name === 'AbortError' || error?.name === 'TimeoutError' ? 'timeout' : 'network');
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new ProviderError(response.status, String(data?.error?.message || data?.error?.status || `HTTP ${response.status}`).slice(0, 300));
      const usage = data.usageMetadata || {};
      if (data.promptFeedback?.blockReason) return { kind: 'block_prompt', text: '', usage, reason: data.promptFeedback.blockReason };
      const candidate = data.candidates?.[0];
      const text = (candidate?.content?.parts || []).filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('');
      const finish = candidate?.finishReason;
      if (['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY'].includes(finish)) return { kind: 'block_output', text: '', usage };
      if (finish === 'RECITATION') return { kind: 'recitation', text: '', usage };
      if (finish === 'MAX_TOKENS') return { kind: 'max_tokens', text, usage };
      if (!text.trim()) return { kind: 'block_output', text: '', usage };
      let json;
      if (request.json) { try { json = JSON.parse(text); } catch { json = undefined; } }
      return { kind: 'ok', text, json, usage, requestId: response.headers.get('x-request-id') || null };
    },
  };
}
