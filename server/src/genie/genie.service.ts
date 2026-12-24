import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CommerceError } from '../common/errors';
import { config } from '../config';
import { ConversationEntity, UserEntity } from '../database/entities';
import { OrdersService } from '../orders/orders.service';
import { ChatMessage, CHAT_MODEL, ChatModel, costUsd } from './chat-model';
import { compactForModel, shrinkOld } from './compact';
import { ConfirmationGate, initialState } from './confirmation-gate';
import { McpToolClient } from './mcp-tool-client';
import { buildSystemPrompt } from './system-prompt';

/** Events streamed to the browser (and to the eval script) over SSE. */
export type GenieEvent =
  | { type: 'conversation'; id: string }
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; id: string; name: string; args: Record<string, unknown> }
  | { type: 'tool_result'; id: string; name: string; ok: boolean; blocked?: boolean; result: unknown; ms: number }
  | { type: 'cart'; cart: unknown }
  | { type: 'preview'; preview: unknown }
  | { type: 'order'; order: unknown }
  | { type: 'done'; text: string; tool_calls: number; steps: number; latency_ms: number; usage: { input_tokens: number; output_tokens: number; estimated: boolean }; cost_usd: number; model: string }
  | { type: 'error'; message: string };

interface TranscriptEntry {
  role: 'user' | 'assistant';
  text: string;
  tools?: { name: string; args: unknown; ok: boolean; blocked?: boolean }[];
  at: string;
}

const MAX_HISTORY_MESSAGES = 40;

@Injectable()
export class GenieService {
  private readonly log = new Logger('Genie');
  private readonly busy = new Set<string>();

  constructor(
    @InjectRepository(ConversationEntity) private readonly conversations: Repository<ConversationEntity>,
    @Inject(CHAT_MODEL) private readonly model: ChatModel,
    private readonly orders: OrdersService,
  ) {}

  async listConversations(userId: string) {
    const rows = await this.conversations.find({ where: { userId }, order: { updatedAt: 'DESC' }, take: 20, select: { id: true, title: true, updatedAt: true } });
    return rows.map((c) => ({ id: c.id, title: c.title, updated_at: c.updatedAt }));
  }

  async getConversation(userId: string, id: string) {
    const c = await this.conversations.findOne({ where: { id, userId } });
    if (!c) throw new CommerceError('NOT_FOUND', 'Conversation not found');
    return { id: c.id, title: c.title, transcript: c.transcript, pending_confirmation: c.state.pendingConfirmation };
  }

  private async loadOrCreate(user: UserEntity, id: string | undefined, firstMessage: string): Promise<ConversationEntity> {
    if (id) {
      const c = await this.conversations.findOne({ where: { id, userId: user.id } });
      if (!c) throw new CommerceError('NOT_FOUND', 'Conversation not found');
      return c;
    }
    return this.conversations.save(
      this.conversations.create({ userId: user.id, title: firstMessage.slice(0, 60), messages: [], transcript: [], state: initialState() }),
    );
  }

  /** History for the model: last N messages, starting at a user message, old tool output shortened. */
  private history(messages: ChatMessage[]): ChatMessage[] {
    let start = Math.max(0, messages.length - MAX_HISTORY_MESSAGES);
    while (start < messages.length && messages[start].role !== 'user') start++;
    return messages.slice(start).map((m) => (m.role === 'tool' ? { ...m, content: shrinkOld(m.content) } : m));
  }

  /**
   * One user turn: think → call tools → think … → answer. Every tool call goes over MCP
   * with the user's own token, and through the confirmation gate first.
   */
  async runTurn(user: UserEntity, bearerToken: string, conversationId: string | undefined, userText: string, emit: (e: GenieEvent) => void): Promise<void> {
    const started = Date.now();
    const conv = await this.loadOrCreate(user, conversationId, userText);
    if (this.busy.has(conv.id)) throw new CommerceError('VALIDATION_ERROR', 'Genie is still answering the previous message in this chat.');
    this.busy.add(conv.id);
    emit({ type: 'conversation', id: conv.id });

    const state = conv.state ?? initialState();
    state.turn += 1;
    const gate = new ConfirmationGate(state, state.turn);
    gate.onUserMessage(userText);

    const newMessages: ChatMessage[] = [{ role: 'user', content: userText }];
    const toolTrace: NonNullable<TranscriptEntry['tools']> = [];
    let finalText = '';
    let toolCalls = 0;
    let steps = 0;
    const usage = { inputTokens: 0, outputTokens: 0, estimated: false };
    let mcp: McpToolClient | null = null;

    try {
      if (!this.model.configured) {
        throw new CommerceError('VALIDATION_ERROR', 'Genie is not configured: set LLM_API_KEY on the server.');
      }
      mcp = await McpToolClient.connect(bearerToken);
      const usual = await this.orders.usualOrders(user.id);
      const system: ChatMessage = { role: 'system', content: buildSystemPrompt(user, usual) };
      const past = this.history(conv.messages as ChatMessage[]);

      for (steps = 1; steps <= config.llm.maxSteps; steps++) {
        const res = await this.model.complete([system, ...past, ...newMessages], mcp.tools, (delta) => emit({ type: 'text', delta }));
        usage.inputTokens += res.usage.inputTokens;
        usage.outputTokens += res.usage.outputTokens;
        usage.estimated ||= res.usage.estimated;

        newMessages.push({
          role: 'assistant',
          content: res.content || null,
          ...(res.toolCalls.length ? { tool_calls: res.toolCalls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.arguments }, ...(c.extra ? { extra_content: c.extra } : {}) })) } : {}),
        });
        if (res.content) finalText += (finalText ? '\n\n' : '') + res.content;
        if (!res.toolCalls.length) break;

        for (const call of res.toolCalls) {
          toolCalls++;
          let args: Record<string, unknown> = {};
          try {
            args = call.arguments ? JSON.parse(call.arguments) : {};
          } catch {
            args = {};
          }
          emit({ type: 'tool_call', id: call.id, name: call.name, args });
          const t0 = Date.now();
          const decision = gate.beforeTool(call.name, args);
          let ok: boolean;
          let data: Record<string, unknown> | null;
          if (!decision.allowed) {
            ok = false;
            data = { error: 'BLOCKED_BY_GENIE', message: decision.reason };
          } else {
            const out = await mcp.call(call.name, decision.args);
            ok = out.ok;
            data = out.data;
          }
          gate.afterTool(call.name, ok, data);
          emit({ type: 'tool_result', id: call.id, name: call.name, ok, blocked: !decision.allowed || undefined, result: data, ms: Date.now() - t0 });
          toolTrace.push({ name: call.name, args: decision.allowed ? decision.args : args, ok, ...(decision.allowed ? {} : { blocked: true }) });
          if (ok && (call.name === 'add_to_cart' || call.name === 'view_cart')) emit({ type: 'cart', cart: data });
          if (ok && call.name === 'preview_order') emit({ type: 'preview', preview: data });
          if (ok && (call.name === 'place_order' || call.name === 'cancel_order')) emit({ type: 'order', order: data });
          newMessages.push({ role: 'tool', tool_call_id: call.id, content: compactForModel(call.name, ok, data, user.diet) });
        }
      }

      if (!finalText.trim()) {
        finalText = 'Sorry, I could not finish that. Could you rephrase or tell me a bit more about what you would like?';
        emit({ type: 'text', delta: finalText });
        newMessages.push({ role: 'assistant', content: finalText });
      }
    } catch (e) {
      const msg = e instanceof CommerceError ? e.message : 'Genie hit an error talking to the model. Please try again.';
      if (!(e instanceof CommerceError)) this.log.error((e as Error).stack ?? String(e));
      emit({ type: 'error', message: msg });
      finalText ||= msg;
      // Keep the history valid: drop a dangling assistant tool_calls message without results.
      const last = newMessages[newMessages.length - 1];
      if (last?.role === 'assistant' && last.tool_calls) newMessages.pop();
      newMessages.push({ role: 'assistant', content: finalText });
    } finally {
      await mcp?.close();
      conv.messages = [...(conv.messages as ChatMessage[]), ...newMessages];
      conv.transcript = [
        ...(conv.transcript as TranscriptEntry[]),
        { role: 'user', text: userText, at: new Date(started).toISOString() },
        { role: 'assistant', text: finalText, tools: toolTrace, at: new Date().toISOString() },
      ];
      conv.state = state;
      await this.conversations.save(conv).catch((err) => this.log.error(`Saving conversation failed: ${(err as Error).message}`));
      this.busy.delete(conv.id);
      emit({
        type: 'done',
        text: finalText,
        tool_calls: toolCalls,
        steps: Math.min(steps, config.llm.maxSteps),
        latency_ms: Date.now() - started,
        usage: { input_tokens: usage.inputTokens, output_tokens: usage.outputTokens, estimated: usage.estimated },
        cost_usd: Number(costUsd(usage).toFixed(6)),
        model: this.model.name,
      });
    }
  }
}
