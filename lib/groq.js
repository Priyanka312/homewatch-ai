// Thin wrapper around Groq's OpenAI-compatible API (free tier).
const BASE = process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1';

export const MODELS = {
  vision: process.env.GROQ_VISION_MODEL || 'qwen/qwen3.6-27b',
  text: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
  // Alerts run on every changed frame, so they use a smaller, faster model with more free-tier room.
  fast: process.env.GROQ_ALERT_MODEL || 'openai/gpt-oss-20b'
};

// Vision models differ by account and change over time: try each until one works, then remember it.
const VISION_CANDIDATES = [
  process.env.GROQ_VISION_MODEL,
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
  'qwen/qwen3.6-27b',
  'qwen/qwen3.8-27b',
  'meta-models/muse-spark-open'
].filter(Boolean);
let workingVision = null;

export async function groqVision(body, opts) {
  const list = workingVision ? [workingVision, ...VISION_CANDIDATES.filter((m) => m !== workingVision)] : VISION_CANDIDATES;
  let lastErr;
  for (const model of list) {
    try {
      const res = await groq({ ...body, model }, opts);
      workingVision = model;
      return res;
    } catch (e) {
      lastErr = e;
      // Only move on when this model is unavailable or can't take images; other errors (busy, key) stop here.
      if (!(e.code === 'upstream' && /\b(404|400)\b/.test(e.message) && /model|image|vision|support|exist|access/i.test(e.message))) throw e;
    }
  }
  throw lastErr;
}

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
  if (r.status === 429) {
    const e = new Error('Groq rate limit'); e.code = 'rate_limited';
    e.retryAfter = Math.min(60, Math.max(1, Number(r.headers.get('retry-after')) || 6)); throw e;
  }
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
  return Response.json({ error: message, code: e?.code || 'error', detail: e?.message, retryAfter: e?.retryAfter }, { status });
}
