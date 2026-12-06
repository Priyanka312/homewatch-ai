// The three HomeWatch agents. Each runs its own tool-calling loop and decides what to look at next.
import { groq, groqVision, MODELS, parseJson } from './groq.js';
import { searchFrames, recentFrames, spans, overview } from './timeline.js';

const fn = (name, description, properties = {}, required = []) => ({
  type: 'function', function: { name, description, parameters: { type: 'object', properties, required } }
});

// Generic loop: the model calls tools until it answers (max `steps` tool rounds).
export async function runAgent({ system, user, tools, handlers, steps = 5, call = groq, model = MODELS.text }) {
  const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
  const trace = [];
  for (let i = 0; i <= steps; i++) {
    const last = i === steps;
    const ask = (withTools) => call({
      model, temperature: 0.1, max_tokens: 900, messages,
      ...(withTools ? { tools, tool_choice: 'auto' } : {})
    });
    let res;
    try { res = await ask(!last); } catch (e) {
      // The model sometimes invents a tool (e.g. "json") and Groq rejects the turn: try once more,
      // then fall back to a plain answer from what it has gathered so far.
      if (last || !/tool call validation/i.test(e?.message || '')) throw e;
      try { res = await ask(true); } catch (e2) {
        if (!/tool call validation/i.test(e2?.message || '')) throw e2;
        res = await ask(false);
        const msg = res?.choices?.[0]?.message || {};
        return { text: msg.content || '', trace };
      }
    }
    const msg = res?.choices?.[0]?.message || {};
    const toolCalls = msg.tool_calls || [];
    if (!toolCalls.length || last) return { text: msg.content || '', trace };
    messages.push({ role: 'assistant', content: msg.content || '', tool_calls: toolCalls });
    for (const tc of toolCalls) {
      let args = {};
      try { args = JSON.parse(tc.function?.arguments || '{}'); } catch {}
      const h = handlers[tc.function?.name];
      let out;
      try { out = h ? await h(args) : { error: 'unknown tool' }; } catch (e) { out = { error: String(e?.message || e) }; }
      trace.push({ tool: tc.function?.name, args });
      messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(out).slice(0, 12000) });
    }
  }
  return { text: '', trace };
}

// ---------- Chat agent: answers questions about the footage, and can create alerts ----------
// Swap any frame ids the model leaked into the answer for their clock labels.
export function tidyIds(text, frames) {
  const byId = new Map(frames.map((f) => [String(f.id), f.label]));
  return text
    .replace(/\s*\((?:frames?|ids?)\s+([\w-]+)(?:\s*(?:,|and)\s*[\w-]+)*\)/gi, (m, id) => (byId.has(id) ? ` (at ${byId.get(id)})` : m))
    .replace(/\bframe\s+([\w-]+)/gi, (m, id) => (byId.has(id) ? `at ${byId.get(id)}` : m));
}

export async function chatAgent({ question, history = [], frames = [], events = [], rules = [], correction = '', source = 'this camera', call }) {
  const actions = [];
  const tools = [
    fn('get_timeline_overview', 'The whole log at a glance: similar consecutive moments merged into time ranges, with every moment that has people kept separately. Start here for "did anyone…", "what happened…" or "who…" questions.'),
    fn('search_frames', 'Find logged frames whose description mentions any of the keywords, optionally within a time range (seconds into the footage). Returns id, time and description.', {
      keywords: { type: 'string', description: 'Space-separated keywords, e.g. "package door" or "red jacket"' },
      from_seconds: { type: 'number' }, to_seconds: { type: 'number' }, limit: { type: 'number' }
    }),
    fn('get_time_spans', 'For duration questions: continuous periods where the keywords were visible, with start, end and length in seconds.', {
      keywords: { type: 'string' }
    }, ['keywords']),
    fn('get_recent_frames', 'The most recent logged frames.', { n: { type: 'number' } }),
    fn('get_alert_history', 'Alerts that have fired so far, with times and reasons.'),
    fn('add_alert_rule', 'Create a new plain-English alert rule when the user asks to be told about something.', {
      rule: { type: 'string', description: 'The rule, e.g. "a package is left at the door"' }
    }, ['rule'])
  ];
  const handlers = {
    get_timeline_overview: () => overview(frames),
    search_frames: (a) => searchFrames(frames, { keywords: a.keywords, from: a.from_seconds ?? null, to: a.to_seconds ?? null, limit: a.limit || 20 }),
    get_time_spans: (a) => spans(frames, a.keywords),
    get_recent_frames: (a) => recentFrames(frames, a.n || 6),
    get_alert_history: () => events.slice(-20),
    add_alert_rule: (a) => { const rule = String(a.rule || '').trim().slice(0, 200); if (rule) actions.push({ type: 'add_rule', rule }); return { ok: Boolean(rule), rule }; }
  };
  const system = `You are HomeWatch AI, a friendly assistant that has been watching ${source}. You talk with the user about what the camera saw.
You only know what is in the frame log (one description every few seconds). Use the tools to look things up before answering; for questions about what happened or who came, call get_timeline_overview first so you see the whole log, including the most recent moments. Never guess or invent people, times or events. Different clothing means a different person.
Times: use the "time" labels from the log. For "how long" questions use get_time_spans. For "who/what" questions use the distinguishing details in descriptions (clothing, colors, objects).
If the log doesn't show something, say so plainly. Keep answers short and conversational (1 to 3 sentences): they may be read aloud. When it helps, offer to set an alert. If the user asks to be alerted, call add_alert_rule.
Current alert rules: ${rules.map((r) => `"${r.text}"`).join(', ') || 'none'}. Frames logged: ${frames.length}${frames.length ? ` (from ${frames[0].label} to ${frames[frames.length - 1].label})` : ''}.
Say times using the frame labels, never frame ids. Reply with ONLY a JSON object: {"answer": "...", "frame_ids": ["ids of the frames that support the answer, at most 4"]}.${correction ? `\nA checker looked at the actual frames and objected to your previous answer: "${correction}". Fix the answer accordingly.` : ''}`;
  const convo = history.slice(-6).map((m) => `${m.role === 'user' ? 'User' : 'HomeWatch'}: ${m.content}`).join('\n');
  const user = `${convo ? `Conversation so far:\n${convo}\n\n` : ''}User: ${question}`;
  const { text, trace } = await runAgent({ system, user, tools, handlers, call });
  const j = parseJson(text) || {};
  const known = new Set(frames.map((f) => f.id));
  return {
    answer: tidyIds((j.answer || text || '').toString(), frames).trim() || "I couldn't find that in the footage.",
    frame_ids: (Array.isArray(j.frame_ids) ? j.frame_ids : []).map(String).filter((id) => known.has(id)).slice(0, 4),
    actions, trace
  };
}

// ---------- Alert engine: decides whether a new frame should fire any rule (no repeats) ----------
export async function alertAgent({ frame, frames = [], rules = [], events = [], call }) {
  if (!rules.length || !frame) return { fire: [], trace: [] };
  const tools = [
    fn('get_recent_frames', 'Frames just before the current one, to understand what was already happening.', { n: { type: 'number' } }),
    fn('get_recent_alert_events', 'Recent alerts for a rule, to avoid firing again for the same situation.', { rule_id: { type: 'string' } })
  ];
  const before = frames.filter((f) => f.t < frame.t);
  const handlers = {
    get_recent_frames: (a) => recentFrames(before, a.n || 6),
    get_recent_alert_events: (a) => events.filter((e) => !a.rule_id || e.rule_id === a.rule_id).slice(-10)
  };
  const system = `You are the HomeWatch alert engine. For the CURRENT frame, decide which alert rules it triggers.
Fire a rule only when the current frame clearly matches it AND it is a new situation. The recent frames and recent alerts are already given below; use them to avoid repeats: if the same situation was already alerted (same person still there, same package still waiting, door still open), do NOT fire again. Fire again only if something materially changed (a different person, the item taken or reappearing, etc.).
Delivery vs. taking: a person carrying a box TO the porch and leaving it there is a DELIVERY, not taking. "Taking" means a package that was already sitting there (see recent frames) is picked up, carried off, or is gone after a different person was there. A delivery person holding the box they are about to put down is not taking it.
Only call a tool if you truly need more history than what is given.
Reply with ONLY JSON: {"fire": [{"rule_id": "...", "reason": "one short sentence describing what happened, with the time"}]} (empty list if nothing fires).`;
  const context = { recent_frames: recentFrames(before, 6), recent_alerts: events.slice(-8) };
  const user = `Rules:\n${rules.map((r) => `- id ${r.id}: ${r.text}`).join('\n')}\n\nContext: ${JSON.stringify(context)}\n\nCURRENT frame (time ${frame.label}, id ${frame.id}): ${JSON.stringify({ summary: frame.summary, people: frame.people, objects: frame.objects, doors: frame.doors })}`;
  let out;
  try { out = await runAgent({ system, user, tools, handlers, steps: 2, call, model: MODELS.fast }); }
  catch (e) {
    if (!(e?.code === 'upstream' && /\b(404|400)\b/.test(e.message || '') && /model/i.test(e.message || ''))) throw e;
    out = await runAgent({ system, user, tools, handlers, steps: 2, call, model: MODELS.text }); // fast model not available on this account
  }
  const { text, trace } = out;
  const j = parseJson(text) || {};
  const ids = new Set(rules.map((r) => r.id));
  const fire = (Array.isArray(j.fire) ? j.fire : []).filter((f) => ids.has(String(f.rule_id))).map((f) => ({ rule_id: String(f.rule_id), reason: String(f.reason || '').slice(0, 240) }));
  return { fire, trace };
}

// ---------- Validation agent: looks at the actual images and checks a claim ----------
// Times come from the app's own log, so the checker judges events only.
export function stripTimes(text) {
  return String(text || '')
    .replace(/\b(at|around|by|from|until|to)?\s*\d{1,2}:\d{2}(:\d{2})?(\s*[ap]\.?m\b)?/gi, '')
    .replace(/\s+([.,])/g, '$1').replace(/\s{2,}/g, ' ').trim();
}
export async function validateClaim({ claim, images = [], call = groqVision }) {
  const imgs = images.filter((i) => typeof i?.dataUrl === 'string' && i.dataUrl.startsWith('data:image/')).slice(0, 4);
  if (!claim || !imgs.length) return { supported: true, checked: false };
  try {
    const content = [
      { type: 'text', text: `You are a careful checker. Below are camera frames from the app's log. Is this statement supported by what is visible in them? Judge only WHAT happened: people, what they do, objects, clothing, doors. Be strict about those, but allow normal paraphrasing.\nIgnore all times, dates and clocks: the times in the statement come from the app's log and are correct, even if the video shows a different timestamp overlay. Also ignore on-screen text such as camera names.\nStatement: "${stripTimes(claim)}"\nReply with ONLY JSON: {"supported": true|false, "objection": "if false, one short sentence saying what the frames actually show"}` },
      ...imgs.flatMap((i) => [{ type: 'text', text: `Frame at ${i.label || '?'}:` }, { type: 'image_url', image_url: { url: i.dataUrl } }])
    ];
    const res = await call({ temperature: 0, max_tokens: 300, messages: [{ role: 'user', content }] }, { timeout: 30_000 });
    const j = parseJson(res?.choices?.[0]?.message?.content) || {};
    if (typeof j.supported !== 'boolean') return { supported: true, checked: false };
    return { supported: j.supported, objection: j.supported ? '' : String(j.objection || '').slice(0, 240), checked: true };
  } catch {
    return { supported: true, checked: false }; // fail open: checking problems never block the answer
  }
}
