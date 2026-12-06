// Chat agent: answers questions about the footage (typed or spoken) and can add alert rules.
import { chatAgent } from '../../../lib/agents.js';
import { errorResponse } from '../../../lib/groq.js';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(req) {
  let b;
  try { b = await req.json(); } catch { return Response.json({ error: 'Bad request' }, { status: 400 }); }
  const question = String(b?.question || '').trim().slice(0, 500);
  if (!question) return Response.json({ error: 'Ask a question first.' }, { status: 400 });
  try {
    const r = await chatAgent({
      question,
      history: Array.isArray(b.history) ? b.history : [],
      frames: Array.isArray(b.frames) ? b.frames.slice(-800) : [],
      events: Array.isArray(b.events) ? b.events : [],
      rules: Array.isArray(b.rules) ? b.rules : [],
      correction: String(b.correction || '').slice(0, 300),
      source: String(b.source || 'this camera').slice(0, 60)
    });
    return Response.json({ answer: r.answer, frame_ids: r.frame_ids, actions: r.actions, steps: r.trace.length });
  } catch (e) {
    return errorResponse(e);
  }
}
