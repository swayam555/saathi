// OpenAI-compatible client: streaming chat completions and Whisper transcription.
// Works with Groq (default), OpenAI, Ollama, LM Studio, OpenRouter and similar servers.

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readError(res) {
  let text = '';
  try { text = await res.text(); } catch { /* ignore */ }
  let msg = text;
  try { msg = JSON.parse(text)?.error?.message || text; } catch { /* not JSON */ }
  if (res.status === 401) msg = `The API key was rejected (${msg || 'unauthorized'}). Check it in Settings.`;
  if (res.status === 429) msg = `Rate limit reached at the AI provider: ${msg}`;
  return new ApiError(res.status, msg || `HTTP ${res.status}`);
}

// Parses a text/event-stream body into `data:` payloads.
async function* sseData(body) {
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of body) {
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
  }
  if (buf.startsWith('data:')) yield buf.slice(5).trim();
}

// Some models wrap private reasoning in <think>…</think>; the user only sees the answer.
class ThinkFilter {
  constructor() { this.inThink = false; this.buf = ''; }

  push(text) {
    this.buf += text;
    let out = '';
    for (;;) {
      if (this.inThink) {
        const end = this.buf.indexOf('</think>');
        if (end < 0) { this.buf = this.buf.slice(-8); return out; }
        this.buf = this.buf.slice(end + 8).replace(/^\s+/, '');
        this.inThink = false;
      } else {
        const start = this.buf.indexOf('<think>');
        if (start < 0) {
          // keep a possible partial "<think" at the end
          const keep = this.buf.lastIndexOf('<');
          if (keep >= 0 && '<think>'.startsWith(this.buf.slice(keep))) {
            out += this.buf.slice(0, keep); this.buf = this.buf.slice(keep);
          } else { out += this.buf; this.buf = ''; }
          return out;
        }
        out += this.buf.slice(0, start);
        this.buf = this.buf.slice(start + 7);
        this.inThink = true;
      }
    }
  }

  end() { const rest = this.inThink ? '' : this.buf; this.buf = ''; return rest; }
}

function modelParams(baseUrl, model, smart) {
  const p = {};
  const groq = /api\.groq\.com/.test(baseUrl);
  if (/gpt-oss/.test(model)) {
    p.reasoning_effort = smart ? 'high' : 'low';
    if (groq) p.include_reasoning = false;
  } else if (groq && /qwen/.test(model)) {
    p.reasoning_format = 'hidden';
    if (!smart) p.reasoning_effort = 'none';
  }
  return p;
}

class AiClient {
  constructor(getConfig, fetchImpl = globalThis.fetch) {
    this.getConfig = getConfig; // () => ({ baseUrl, key })
    this.fetch = fetchImpl;
  }

  url(p) { return `${this.getConfig().baseUrl.replace(/\/+$/, '')}${p}`; }

  headers(extra = {}) {
    const { key } = this.getConfig();
    return { ...(key ? { Authorization: `Bearer ${key}` } : {}), 'User-Agent': 'Saathi/1.0', ...extra };
  }

  // Yields text deltas. `signal` cancels the request.
  async* chat({ model, messages, smart = false, maxTokens = 2048, signal }) {
    const { baseUrl } = this.getConfig();
    const body = { model, messages, stream: true, max_completion_tokens: maxTokens, temperature: smart ? 0.4 : 0.3, ...modelParams(baseUrl, model, smart) };
    const res = await this.fetch(this.url('/chat/completions'), {
      method: 'POST', headers: this.headers({ 'Content-Type': 'application/json' }), body: JSON.stringify(body), signal,
    });
    if (!res.ok) throw await readError(res);
    const think = new ThinkFilter();
    for await (const data of sseData(res.body)) {
      if (data === '[DONE]') break;
      let j;
      try { j = JSON.parse(data); } catch { continue; }
      if (j.error) throw new ApiError(500, j.error.message || 'stream error');
      const delta = j.choices?.[0]?.delta?.content;
      if (delta) { const t = think.push(delta); if (t) yield t; }
    }
    const rest = think.end();
    if (rest) yield rest;
  }

  async complete(opts) {
    let out = '';
    for await (const t of this.chat(opts)) out += t;
    return out.trim();
  }

  // Returns { text, segments } (verbose_json) for one WAV utterance.
  async transcribe({ wav, model, language, prompt, signal }) {
    const form = new FormData();
    form.append('file', new Blob([wav], { type: 'audio/wav' }), 'utterance.wav');
    form.append('model', model);
    form.append('response_format', 'verbose_json');
    form.append('temperature', '0');
    if (language && language !== 'auto') form.append('language', language);
    if (prompt) form.append('prompt', prompt);
    const res = await this.fetch(this.url('/audio/transcriptions'), { method: 'POST', headers: this.headers(), body: form, signal });
    if (!res.ok) throw await readError(res);
    const j = await res.json();
    return { text: String(j.text || '').trim(), segments: Array.isArray(j.segments) ? j.segments : [], language: j.language };
  }

  async listModels() {
    const res = await this.fetch(this.url('/models'), { headers: this.headers() });
    if (!res.ok) throw await readError(res);
    const j = await res.json();
    return (j.data || []).map((m) => m.id).sort();
  }
}

module.exports = { AiClient, ApiError, sseData, ThinkFilter, modelParams };
