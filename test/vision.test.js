import { test } from 'node:test';
import assert from 'node:assert/strict';

test('vision falls back to the next model when one does not exist, then remembers it', async () => {
  process.env.GROQ_API_KEY = 'x';
  const seen = [];
  globalThis.fetch = async (_u, o) => {
    const { model } = JSON.parse(o.body); seen.push(model);
    if (model.startsWith('meta-llama/llama-4-scout')) return new Response(JSON.stringify({ error: { message: `The model \`${model}\` does not exist or you do not have access to it.` } }), { status: 404 });
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"summary":"ok"}' } }] }), { status: 200 });
  };
  const { groqVision } = await import('../lib/groq.js');
  await groqVision({ messages: [] });
  assert.deepEqual(seen, ['meta-llama/llama-4-scout-17b-16e-instruct', 'meta-llama/llama-4-maverick-17b-128e-instruct']);
  await groqVision({ messages: [] });
  assert.equal(seen[2], 'meta-llama/llama-4-maverick-17b-128e-instruct');
});
