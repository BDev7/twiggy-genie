/** The OpenAI-compatible adapter against a local fake provider that streams like Gemini/Groq do. */
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { OpenAiCompatibleModel } from '../src/genie/chat-model';

type Chunk = Record<string, unknown>;
let server: Server;
let base = '';
let next: { status?: number; chunks: Chunk[] } = { chunks: [] };
let lastBody: any = null;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      lastBody = JSON.parse(body || '{}');
      if (next.status && next.status !== 200) {
        res.writeHead(next.status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'boom' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const c of next.chunks) res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'm', ...c })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const model = () => new OpenAiCompatibleModel({ baseUrl: base, apiKey: 'k', model: 'test-model', maxRetries: 0 });
const tools = [{ type: 'function' as const, function: { name: 'view_cart', description: 'd', parameters: { type: 'object', properties: {} } } }];

it('streams text deltas and reports real usage', async () => {
  next = {
    chunks: [
      { choices: [{ index: 0, delta: { content: 'Hel' } }] },
      { choices: [{ index: 0, delta: { content: 'lo' } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 120, completion_tokens: 7, total_tokens: 127 } },
    ],
  };
  const deltas: string[] = [];
  const r = await model().complete([{ role: 'user', content: 'hi' }], tools, (d) => deltas.push(d));
  expect(deltas.join('')).toBe('Hello');
  expect(r).toMatchObject({ content: 'Hello', toolCalls: [], usage: { inputTokens: 120, outputTokens: 7, estimated: false } });
  expect(lastBody).toMatchObject({ model: 'test-model', stream: true, stream_options: { include_usage: true } });
  expect(lastBody.tools[0].function.name).toBe('view_cart');
});

it('stitches tool calls split across many chunks, including two parallel calls', async () => {
  const args = JSON.stringify({ dish_id: 'D0001', quantity: 2 });
  next = {
    chunks: [
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'add_to_cart', arguments: '' } }] } }] },
      ...args.match(/.{1,5}/g)!.map((p) => ({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: p } }] } }] })),
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: 'call_b', type: 'function', function: { name: 'view_cart', arguments: '{}' } }] } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    ],
  };
  const r = await model().complete([{ role: 'user', content: 'x' }], tools, () => undefined);
  expect(r.toolCalls).toEqual([
    { id: 'call_a', name: 'add_to_cart', arguments: args },
    { id: 'call_b', name: 'view_cart', arguments: '{}' },
  ]);
});

it('invents ids for providers that omit them, and estimates usage (flagged) when it is missing', async () => {
  next = { chunks: [{ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: 'view_cart', arguments: '{}' } }] } }] }] };
  const r = await model().complete([{ role: 'user', content: 'x'.repeat(400) }], tools, () => undefined);
  expect(r.toolCalls[0].id).toMatch(/^call_/);
  expect(r.usage.estimated).toBe(true);
  expect(r.usage.inputTokens).toBeGreaterThan(100);
});

it('surfaces provider errors as exceptions (the agent turns them into a friendly error event)', async () => {
  next = { status: 500, chunks: [] };
  await expect(model().complete([{ role: 'user', content: 'x' }], tools, () => undefined)).rejects.toThrow();
});

it('reports unconfigured when there is no key', () => {
  expect(new OpenAiCompatibleModel({ apiKey: '' }).configured).toBe(false);
});

it('keeps Gemini 3 thought signatures (extra_content) on tool calls and sends them back', async () => {
  const sig = { google: { thought_signature: 'c2lnbmF0dXJl' } };
  next = {
    chunks: [
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_g', type: 'function', function: { name: 'view_cart', arguments: '{}' }, extra_content: sig }] } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    ],
  };
  const r = await model().complete([{ role: 'user', content: 'x' }], tools, () => undefined);
  expect(r.toolCalls[0].extra).toEqual(sig);

  next = { chunks: [{ choices: [{ index: 0, delta: { content: 'ok' } }] }] };
  await model().complete(
    [
      { role: 'user', content: 'x' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'call_g', type: 'function', function: { name: 'view_cart', arguments: '{}' }, extra_content: sig }] },
      { role: 'tool', tool_call_id: 'call_g', content: '{}' },
    ],
    tools,
    () => undefined,
  );
  expect(lastBody.messages[1].tool_calls[0].extra_content).toEqual(sig);
});
