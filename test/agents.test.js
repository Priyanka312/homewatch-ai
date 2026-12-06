import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchFrames, spans, overview } from '../lib/timeline.js';
import { tidyIds, chatAgent, alertAgent, validateClaim, stripTimes } from '../lib/agents.js';

const frames = [
  { id: 'f1', t: 0, label: '0:00', summary: 'Empty porch, door closed.', people: [], objects: [], tags: ['quiet'], doors: 'closed' },
  { id: 'f2', t: 10, label: '0:10', summary: 'A delivery person in a red jacket places a package by the door.', people: ['delivery person in red jacket'], objects: ['package'], tags: ['person', 'package'], doors: 'closed' },
  { id: 'f3', t: 20, label: '0:20', summary: 'A package sits by the closed door.', people: [], objects: ['package'], tags: ['package'], doors: 'closed' },
  { id: 'f4', t: 30, label: '0:30', summary: 'A woman in a grey hoodie picks up the package.', people: ['woman in grey hoodie'], objects: ['package'], tags: ['person', 'package'], doors: 'open' }
];

test('search finds plural/singular keywords and time ranges', () => {
  assert.deepEqual(searchFrames(frames, { keywords: 'packages' }).map((f) => f.id), ['f2', 'f3', 'f4']);
  assert.deepEqual(searchFrames(frames, { keywords: 'person', from: 15 }).map((f) => f.id), ['f4']);
  assert.deepEqual(searchFrames(frames, { keywords: 'hoodie' }).map((f) => f.id), ['f4']);
});

test('spans measure how long something was visible', () => {
  assert.deepEqual(spans(frames, 'package'), [{ start: '0:10', end: '0:30', seconds: 20, frames: 3 }]);
});

// Fake model: first call asks for a tool, second call answers using the tool result.
function scripted(replies) {
  const calls = [];
  const call = async (body) => { calls.push(body); const r = replies[calls.length - 1]; return { choices: [{ message: typeof r === 'function' ? r(body) : r }] }; };
  return { call, calls };
}

test('chat agent uses tools, keeps only real frame ids, and can add an alert', async () => {
  const { call, calls } = scripted([
    { content: '', tool_calls: [{ id: 'a', function: { name: 'search_frames', arguments: '{"keywords":"package"}' } }, { id: 'b', function: { name: 'add_alert_rule', arguments: '{"rule":"a package is left at the door"}' } }] },
    (body) => {
      const toolMsg = body.messages.filter((m) => m.role === 'tool').map((m) => m.content).join(' ');
      assert.match(toolMsg, /red jacket/);
      return { content: '{"answer":"A delivery person in a red jacket left a package at 0:10. I added the alert.","frame_ids":["f2","nope"]}' };
    }
  ]);
  const r = await chatAgent({ question: 'Did anyone leave a package? Alert me next time.', frames, call });
  assert.equal(calls.length, 2);
  assert.ok(calls[0].tools.length >= 4);
  assert.match(r.answer, /0:10/);
  assert.deepEqual(r.frame_ids, ['f2']);
  assert.deepEqual(r.actions, [{ type: 'add_rule', rule: 'a package is left at the door' }]);
});

test('alert engine only sees earlier frames and drops unknown rules', async () => {
  const { call } = scripted([
    { content: '', tool_calls: [{ id: 'x', function: { name: 'get_recent_frames', arguments: '{"n":5}' } }, { id: 'y', function: { name: 'get_recent_alert_events', arguments: '{"rule_id":"r1"}' } }] },
    (body) => {
      const tools = body.messages.filter((m) => m.role === 'tool').map((m) => m.content);
      assert.doesNotMatch(tools[0], /grey hoodie/); // future frames are not visible
      assert.match(tools[1], /already/);
      return { content: '{"fire":[{"rule_id":"r1","reason":"repeat"},{"rule_id":"zzz","reason":"x"}]}' };
    }
  ]);
  const r = await alertAgent({ frame: frames[2], frames, rules: [{ id: 'r1', text: 'a package is left at the door' }], events: [{ rule_id: 'r1', time: '0:10', reason: 'already alerted' }], call });
  assert.deepEqual(r.fire.map((f) => f.rule_id), ['r1']);
});

test('alert engine does nothing without rules (no AI call)', async () => {
  let called = false;
  const r = await alertAgent({ frame: frames[1], frames, rules: [], call: async () => { called = true; } });
  assert.deepEqual(r.fire, []); assert.equal(called, false);
});

test('validator reads a verdict, and fails open on errors', async () => {
  const img = [{ label: '0:10', dataUrl: 'data:image/jpeg;base64,AAAA' }];
  const no = await validateClaim({ claim: 'a man in blue', images: img, call: async () => ({ choices: [{ message: { content: '{"supported":false,"objection":"The jacket is red."}' } }] }) });
  assert.deepEqual(no, { supported: false, objection: 'The jacket is red.', checked: true });
  const err = await validateClaim({ claim: 'x', images: img, call: async () => { throw new Error('down'); } });
  assert.deepEqual(err, { supported: true, checked: false });
  const none = await validateClaim({ claim: 'x', images: [] });
  assert.equal(none.checked, false);
});

test('checker ignores times from the log', async () => {
  assert.equal(stripTimes('A package was delivered to the porch at 1:50:15 PM.'), 'A package was delivered to the porch.');
  assert.equal(stripTimes('Left at 0:10 and taken at 1:45.'), 'Left and taken.');
  let prompt = '';
  await validateClaim({ claim: 'Delivered at 1:50:15 PM.', images: [{ label: 'x', dataUrl: 'data:image/jpeg;base64,AA' }], call: async (b) => { prompt = b.messages[0].content[0].text; return { choices: [{ message: { content: '{"supported":true}' } }] }; } });
  assert.doesNotMatch(prompt, /1:50/);
  assert.match(prompt, /Ignore all times/);
});

test('overview merges quiet repeats but keeps every moment with people, including late ones', () => {
  const many = [];
  for (let i = 0; i < 30; i++) many.push({ id: `q${i}`, t: 20 + i * 5, label: `t${i}`, summary: 'A package sits on the mat, no people.', people: [], objects: ['package'], doors: 'none visible' });
  const all = [...frames, ...many, { id: 'thief', t: 200, label: '3:20', summary: 'A person in grey picks up the package.', people: ['person in grey'], objects: ['package'], doors: 'none visible' }];
  const o = overview(all);
  assert.ok(o.length < 10);
  assert.equal(o[o.length - 1].id, 'thief');
  assert.ok(o.some((r) => r.frames >= 30));
});

test('search keeps the most recent matches when there are too many', () => {
  const many = Array.from({ length: 50 }, (_, i) => ({ id: `p${i}`, t: i * 5, label: `${i}`, summary: 'package on the mat', people: [], objects: ['package'] }));
  const r = searchFrames(many, { keywords: 'package', limit: 10 });
  assert.equal(r[r.length - 1].id, 'p49');
  assert.ok(r.some((x) => x.note));
});

test('frame ids in answers become clock times', async () => {
  const { tidyIds } = await import('../lib/agents.js');
  const out = tidyIds('crouched on the porch (frame f100) and left (frame f105).', [{ id: 'f100', label: '2:02:04 PM' }, { id: 'f105', label: '2:02:09 PM' }]);
  assert.equal(out, 'crouched on the porch (at 2:02:04 PM) and left (at 2:02:09 PM).');
});

test('agent survives the model inventing a tool', async () => {
  const { runAgent } = await import('../lib/agents.js');
  let n = 0;
  const call = async (body) => {
    n++;
    if (body.tools) { const e = new Error("Groq 400: Tool call validation failed: attempted to call tool 'json'"); e.code = 'upstream'; throw e; }
    return { choices: [{ message: { content: '{"answer":"ok"}' } }] };
  };
  const r = await runAgent({ system: 's', user: 'u', tools: [], handlers: {}, call });
  assert.equal(r.text, '{"answer":"ok"}');
  assert.equal(n, 3);
});
