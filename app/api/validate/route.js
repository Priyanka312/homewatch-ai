// Validation agent: re-examines the actual frames and checks an answer or alert. Fails open.
import { validateClaim } from '../../../lib/agents.js';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function POST(req) {
  let b;
  try { b = await req.json(); } catch { return Response.json({ supported: true, checked: false }); }
  const r = await validateClaim({ claim: String(b?.claim || '').slice(0, 600), images: Array.isArray(b?.images) ? b.images : [] });
  return Response.json(r);
}
