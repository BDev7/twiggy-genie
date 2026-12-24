import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { config } from '../config';
import type { ToolDef } from './chat-model';

export interface ToolOutcome {
  ok: boolean;
  data: Record<string, unknown> | null;
  text: string;
}

/** Keys that every provider's function-calling accepts. Gemini in particular rejects many others. */
const SAFE_KEYS = new Set(['type', 'description', 'properties', 'required', 'items', 'enum', 'minimum', 'maximum', 'minItems', 'maxItems', 'nullable']);

export function toPortableSchema(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object') return { type: 'object', properties: {} };
  const src = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === 'exclusiveMinimum' && typeof v === 'number') out.minimum = src.type === 'integer' ? v + 1 : v;
    else if (k === 'exclusiveMaximum' && typeof v === 'number') out.maximum = src.type === 'integer' ? v - 1 : v;
    else if (!SAFE_KEYS.has(k)) continue;
    else if (k === 'properties' && v && typeof v === 'object') {
      out.properties = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([pk, pv]) => [pk, toPortableSchema(pv)]));
    } else if (k === 'items') out.items = toPortableSchema(v);
    else out[k] = v;
  }
  if (out.type === 'object' && !out.properties) out.properties = {};
  return out;
}

/**
 * Genie talks to Twiggy exactly like Claude Desktop does: over MCP (Streamable HTTP),
 * with the signed-in user's bearer token. No back door into the services.
 */
export class McpToolClient {
  private constructor(
    private readonly client: Client,
    readonly tools: ToolDef[],
  ) {}

  static async connect(bearerToken: string, url = config.mcpInternalUrl): Promise<McpToolClient> {
    const client = new Client({ name: 'twiggy-genie', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${bearerToken}` } },
    });
    await client.connect(transport);
    const { tools } = await client.listTools();
    const defs: ToolDef[] = tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description ?? t.name, parameters: toPortableSchema(t.inputSchema) },
    }));
    return new McpToolClient(client, defs);
  }

  async call(name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
    try {
      const res = await this.client.callTool({ name, arguments: args });
      const text = (res.content as { type: string; text?: string }[] | undefined)?.find((c) => c.type === 'text')?.text ?? '';
      let data = (res.structuredContent as Record<string, unknown> | undefined) ?? null;
      if (!data && text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = { message: text };
        }
      }
      return { ok: !res.isError, data, text };
    } catch (e) {
      // Protocol-level errors (e.g. schema validation) come back as exceptions.
      const message = (e as Error).message;
      return { ok: false, data: { error: 'TOOL_CALL_FAILED', message }, text: message };
    }
  }

  async close(): Promise<void> {
    await this.client.close().catch(() => undefined);
  }
}
