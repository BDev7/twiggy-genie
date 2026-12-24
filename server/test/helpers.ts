import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { CHAT_MODEL, ChatMessage, ChatModel, ModelResponse, ToolDef } from '../src/genie/chat-model';
import { configureApp } from '../src/main';

export type Step = (messages: ChatMessage[], tools: ToolDef[]) => { content?: string; toolCalls?: { name: string; args: Record<string, unknown> }[]; fail?: string };

/** A fake LLM that plays back scripted steps. Lets us test the agent loop without a network. */
export class ScriptedModel implements ChatModel {
  readonly name = 'scripted';
  readonly configured = true;
  private queue: Step[] = [];
  readonly seen: ChatMessage[][] = [];

  script(...steps: Step[]) {
    this.queue.push(...steps);
  }

  /** Same step forever (for loop-limit tests); cleared by reset(). */
  forever(step: Step) {
    this.queue.push(...Array.from({ length: 50 }, () => step));
  }

  reset() {
    this.queue = [];
  }

  async complete(messages: ChatMessage[], tools: ToolDef[], onText: (d: string) => void): Promise<ModelResponse> {
    this.seen.push(messages);
    const step = this.queue.shift();
    if (!step) return { content: '(script ended)', toolCalls: [], usage: { inputTokens: 1, outputTokens: 1, estimated: false } };
    const r = step(messages, tools);
    if (r.fail) throw new Error(r.fail);
    if (r.content) onText(r.content);
    return {
      content: r.content ?? '',
      toolCalls: (r.toolCalls ?? []).map((c, i) => ({ id: `call_${this.seen.length}_${i}`, name: c.name, arguments: JSON.stringify(c.args) })),
      usage: { inputTokens: 100, outputTokens: 20, estimated: false },
    };
  }
}

export async function startApp(model = new ScriptedModel()): Promise<{ app: NestExpressApplication; model: ScriptedModel }> {
  const ref = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CHAT_MODEL)
    .useValue(model)
    .compile();
  const app = configureApp(ref.createNestApplication<NestExpressApplication>({ bodyParser: false, logger: ['error'] }));
  await app.listen(Number(process.env.PORT), '127.0.0.1');
  return { app, model };
}

export async function evalToken(app: NestExpressApplication, profile: Record<string, unknown>): Promise<string> {
  const res = await request(app.getHttpServer()).post('/api/eval/token').send(profile).expect(200);
  return res.body.token as string;
}

export function api(app: NestExpressApplication, token: string) {
  const s = request(app.getHttpServer());
  const auth = { Authorization: `Bearer ${token}` };
  return {
    get: (url: string) => s.get(url).set(auth),
    post: (url: string, body?: object) => s.post(url).set(auth).send(body ?? {}),
  };
}

/** Parse an SSE body into events. */
export function parseSse(text: string): { event: string; data: any }[] {
  return text
    .split('\n\n')
    .map((block) => {
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      return event && data ? { event, data: JSON.parse(data) } : null;
    })
    .filter((x): x is { event: string; data: any } => !!x);
}
