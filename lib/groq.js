// Thin wrapper around Groq's OpenAI-compatible API (free tier).
const BASE = process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1';

export const MODELS = {
  vision: process.env.GROQ_VISION_MODEL || 'qwen/qwen3.6-27b',
  text: process.env.GROQ_MODEL || 'openai/gpt-oss-120b'
};

export function hasKey() { return Boolean(process.env.GROQ_API_KEY?.trim()); }

export async function groq(body, { timeout = 45_000 } = {}) {
  const key = process.env.GROQ_API_KEY?.trim();
  if (!key) { const e = new Error('No GROQ_API_KEY'); e.code = 'no_key'; throw e; }
  const r = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout)
  });
  if (r.status === 429) { const e = new Error('Groq rate limit'); e.code = 'rate_limited'; throw e; }
  if (!r.ok) {
    let detail = '';
    try { const j = await r.json(); detail = j?.error?.message || ''; } catch {}
    const e = new Error(`Groq ${r.status}${detail ? `: ${detail}` : ''}`); e.code = 'upstream'; throw e;
  }
  return r.json();
}

// Pull a JSON object out of a model reply (handles ```json fences and extra text).
export function parseJson(text) {
  if (!text) return null;
  const t = String(text).replace(/```(?:json)?/gi, '').trim();
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch {} }
  return null;
}

export function errorResponse(e) {
  const status = e?.code === 'no_key' ? 503 : e?.code === 'rate_limited' ? 429 : 502;
  const message = e?.code === 'no_key' ? 'HomeWatch AI is not connected to its AI yet (missing GROQ_API_KEY).'
    : e?.code === 'rate_limited' ? 'The free AI is busy right now. Please wait a moment and try again.'
    : 'The AI service had a problem. Please try again.';
  return Response.json({ error: message, code: e?.code || 'error', detail: e?.message }, { status });
}
