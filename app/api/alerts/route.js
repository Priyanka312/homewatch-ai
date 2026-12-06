// Alert engine: checks a new frame against the plain-English rules, without repeat alerts.
import { alertAgent } from '../../../lib/agents.js';
import { errorResponse } from '../../../lib/groq.js';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(req) {
  let b;
  try { b = await req.json(); } catch { return Response.json({ error: 'Bad request' }, { status: 400 }); }
  try {
    const r = await alertAgent({
      frame: b?.frame,
      frames: Array.isArray(b?.frames) ? b.frames.slice(-200) : [],
      rules: Array.isArray(b?.rules) ? b.rules.slice(0, 10) : [],
      events: Array.isArray(b?.events) ? b.events.slice(-50) : []
    });
    return Response.json({ fire: r.fire, steps: r.trace.length });
  } catch (e) {
    return errorResponse(e);
  }
}
