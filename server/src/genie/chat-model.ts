import OpenAI from 'openai';
import { config } from '../config';

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
  /**
   * Provider-specific data that must be echoed back verbatim with the call on the next
   * request. Gemini 3 puts its thought signature here (extra_content.google.thought_signature)
   * and rejects the follow-up request without it.
   */
  extra?: Record<string, unknown>;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string }; extra_content?: Record<string, unknown> }[];
  tool_call_id?: string;
}

export interface ToolDef {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  estimated: boolean;
}

export interface ModelResponse {
  content: string;
  toolCalls: ToolCall[];
  usage: Usage;
}

/** The only thing the agent needs from an LLM. Tests plug in a scripted implementation. */
export interface ChatModel {
  readonly name: string;
  /** False when no API key is set; Genie then explains instead of failing mid-turn. */
  readonly configured: boolean;
  complete(messages: ChatMessage[], tools: ToolDef[], onText: (delta: string) => void): Promise<ModelResponse>;
}

export const CHAT_MODEL = Symbol('CHAT_MODEL');

/**
 * Any OpenAI-compatible chat endpoint (Gemini, Groq, OpenRouter, OpenAI), streamed.
 * Tool-call deltas are stitched back together by index.
 */
export class OpenAiCompatibleModel implements ChatModel {
  private readonly client: OpenAI;
  readonly name: string;
  readonly configured: boolean;

  constructor(opts: { baseUrl?: string; apiKey?: string; model?: string; maxRetries?: number } = {}) {
    const apiKey = opts.apiKey ?? config.llm.apiKey;
    this.name = opts.model ?? config.llm.model;
    this.configured = !!apiKey;
    this.client = new OpenAI({ apiKey: apiKey || 'missing', baseURL: opts.baseUrl ?? config.llm.baseUrl, maxRetries: opts.maxRetries ?? 3, timeout: 60_000 });
  }

  async complete(messages: ChatMessage[], tools: ToolDef[], onText: (delta: string) => void): Promise<ModelResponse> {
    const reasoning = process.env.LLM_REASONING_EFFORT;
    const stream = await this.client.chat.completions.create({
      model: this.name,
      messages: messages as OpenAI.Chat.Completions.ChatCompletionMessageParam[],
      tools: tools.length ? (tools as OpenAI.Chat.Completions.ChatCompletionTool[]) : undefined,
      temperature: config.llm.temperature,
      stream: true,
      stream_options: { include_usage: true },
      ...(reasoning ? { reasoning_effort: reasoning as 'low' } : {}),
    });

    let content = '';
    const calls: { id: string; name: string; arguments: string; extra?: Record<string, unknown> }[] = [];
    let usage: Usage | null = null;

    for await (const chunk of stream) {
      if (chunk.usage) {
        usage = { inputTokens: chunk.usage.prompt_tokens ?? 0, outputTokens: chunk.usage.completion_tokens ?? 0, estimated: false };
      }
      const delta = chunk.choices?.[0]?.delta;
      if (!delta) continue;
      if (delta.content) {
        content += delta.content;
        onText(delta.content);
      }
      for (const tc of delta.tool_calls ?? []) {
        const idx = typeof tc.index === 'number' ? tc.index : calls.length;
        const slot = (calls[idx] ??= { id: '', name: '', arguments: '' });
        if (tc.id) slot.id = tc.id;
        if (tc.function?.name) slot.name += tc.function.name;
        if (tc.function?.arguments) slot.arguments += tc.function.arguments;
        const extra = (tc as { extra_content?: Record<string, unknown> }).extra_content;
        if (extra) slot.extra = { ...(slot.extra ?? {}), ...extra };
      }
    }

    const toolCalls = calls
      .filter((c) => c && c.name)
      .map((c, i) => ({ id: c.id || `call_${Date.now().toString(36)}_${i}`, name: c.name, arguments: c.arguments || '{}', ...(c.extra ? { extra: c.extra } : {}) }));

    // Some providers omit usage on streams; fall back to a labelled estimate (~4 chars/token).
    usage ??= {
      inputTokens: Math.ceil(JSON.stringify(messages).length / 4) + Math.ceil(JSON.stringify(tools).length / 4),
      outputTokens: Math.ceil((content.length + JSON.stringify(toolCalls).length) / 4),
      estimated: true,
    };
    return { content, toolCalls, usage };
  }
}

export function costUsd(u: { inputTokens: number; outputTokens: number }): number {
  return (u.inputTokens * config.llm.priceInputPerM + u.outputTokens * config.llm.priceOutputPerM) / 1_000_000;
}
