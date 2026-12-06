// Vision step (one fixed call, not an agent): describe one camera frame as structured JSON.
import { groq, MODELS, parseJson, errorResponse } from '../../../lib/groq.js';

export const runtime = 'nodejs';
export const maxDuration = 30;

const PROMPT = `You are looking at one frame from a home or small-business security camera.
Describe only what is visible. Be specific about people (clothing colors, what they are doing, roughly where), vehicles, packages and other notable objects, and whether doors, gates or garage doors are open or closed. Do not guess identities.
Reply with ONLY JSON:
{"summary": "one sentence", "people": ["short description of each person"], "objects": ["notable objects"], "doors": "open" | "closed" | "none visible", "tags": ["2-5 short tags like person, package, vehicle, quiet"]}`;

export async function POST(req) {
  let body;
  try { body = await req.json(); } catch { return Response.json({ error: 'Bad request' }, { status: 400 }); }
  const image = body?.image;
  if (typeof image !== 'string' || !image.startsWith('data:image/') || image.length > 2_500_000) {
    return Response.json({ error: 'Send one JPEG or PNG frame as a data URL.' }, { status: 400 });
  }
  try {
    const res = await groq({
      model: MODELS.vision, temperature: 0.1, max_tokens: 400,
      messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url: image } }] }]
    });
    const j = parseJson(res?.choices?.[0]?.message?.content) || {};
    const list = (x) => (Array.isArray(x) ? x.map(String).map((s) => s.slice(0, 140)).slice(0, 8) : []);
    return Response.json({
      summary: String(j.summary || 'No clear description.').slice(0, 300),
      people: list(j.people), objects: list(j.objects), tags: list(j.tags).slice(0, 5),
      doors: ['open', 'closed'].includes(j.doors) ? j.doors : 'none visible'
    });
  } catch (e) {
    return errorResponse(e);
  }
}
