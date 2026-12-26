import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { callLlm } from '../lib/agent/llm';

afterEach(() => vi.unstubAllEnvs());

it('assembles a streamed tool call, keeps its signature and falls back to the next model', async () => {
  const asked: string[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    const { model } = JSON.parse(raw);
    asked.push(model);
    if (model === 'gone') return void res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":{"message":"no such model"}}');
    const chunk = (call: object) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, ...call }] } }] })}\n\n`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(chunk({ id: 'c1', type: 'function', function: { name: 'search_restaurants', arguments: '{"query":' }, extra_content: { google: { thought_signature: 'sig' } } }));
    res.write(chunk({ function: { arguments: '"dosa"}' } }));
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  vi.stubEnv('LLM_API_KEY', 'test');
  vi.stubEnv('LLM_BASE_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.stubEnv('LLM_MODEL', 'gone,works');
  try {
    const run = callLlm([{ role: 'user', content: 'dosa' }], [], true);
    let step = await run.next();
    while (!step.done) step = await run.next();
    expect(asked).toEqual(['gone', 'works']);
    expect(step.value.toolCalls).toEqual([{ id: 'c1', name: 'search_restaurants', args: '{"query":"dosa"}', extra: { google: { thought_signature: 'sig' } } }]);
  } finally {
    server.close();
  }
});
