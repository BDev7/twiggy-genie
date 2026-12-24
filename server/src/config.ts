import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

// Local dev convenience: load the repo-root .env (never in tests, never overriding real env vars).
const envFile = join(__dirname, '..', '..', '.env');
if (process.env.NODE_ENV !== 'test' && existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

/**
 * All runtime configuration in one place. Every value has a safe local default,
 * so `npm run dev` works with nothing but a local Postgres.
 */
function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Env ${name} must be a number, got "${raw}"`);
  return n;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return raw === 'true' || raw === '1';
}

const port = int('PORT', 3000);

export const config = {
  env: process.env.NODE_ENV ?? 'development',
  port,
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:5432/twiggy',
  databaseSsl: bool('DATABASE_SSL', false),

  /**
   * Public origin of this deployment, used as the OAuth issuer and MCP resource URL.
   * Render sets RENDER_EXTERNAL_URL automatically.
   */
  publicBaseUrl: (process.env.PUBLIC_BASE_URL ?? process.env.RENDER_EXTERNAL_URL ?? `http://localhost:${port}`).replace(/\/$/, ''),

  /** Where Genie (the in-house agent) reaches the MCP server. Same process by default. */
  mcpInternalUrl: process.env.MCP_INTERNAL_URL ?? `http://127.0.0.1:${port}/mcp`,

  commerce: {
    /** How long a preview_order confirmation id stays valid. */
    confirmationTtlSeconds: int('CONFIRMATION_TTL_SECONDS', 600),
    /** Orders above this total need a second, explicit confirmation (M5). */
    highValueThreshold: int('HIGH_VALUE_THRESHOLD', 2000),
    maxQuantityPerLine: 20,
    travelSpeedKmph: int('TRAVEL_SPEED_KMPH', 25),
    pickupBufferMinutes: int('PICKUP_BUFFER_MINUTES', 5),
    deliveryRadiusKm: int('DELIVERY_RADIUS_KM', 15),
    /** If true, open_hours (IST) are enforced in addition to is_open. Off by default, see ARCHITECTURE.md. */
    enforceOpenHours: bool('ENFORCE_OPEN_HOURS', false),
  },

  simulator: {
    /** 5 means a 30-minute delivery plays out in 6 real minutes. */
    timeScale: int('SIM_TIME_SCALE', 5),
    tickMs: int('SIM_TICK_MS', 2000),
    enabled: bool('SIM_ENABLED', true),
  },

  rateLimit: {
    /** Requests per minute per IP for the REST API and MCP endpoint (login and signup are stricter). */
    apiPerMinute: int('RATE_LIMIT_PER_MIN', 300),
    mcpPerMinute: int('MCP_RATE_LIMIT_PER_MIN', 600),
  },

  auth: {
    sessionCookie: 'twiggy_session',
    sessionTtlDays: int('SESSION_TTL_DAYS', 14),
    cookieSecure: bool('COOKIE_SECURE', process.env.NODE_ENV === 'production'),
    bcryptRounds: int('BCRYPT_ROUNDS', 10),
    /** POST /api/eval/token is required by the graders. Can be turned off after judging. */
    evalTokenEnabled: bool('EVAL_TOKEN_ENABLED', true),
  },

  llm: {
    /** Any OpenAI-compatible endpoint: Gemini, Groq, OpenRouter, OpenAI. */
    baseUrl: process.env.LLM_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta/openai/',
    apiKey: process.env.LLM_API_KEY ?? '',
    model: process.env.LLM_MODEL ?? 'gemini-3.5-flash-lite',
    /** USD per 1M tokens, used for the cost numbers in evals and the UI. */
    priceInputPerM: Number(process.env.LLM_PRICE_INPUT_PER_M ?? '0.30'),
    priceOutputPerM: Number(process.env.LLM_PRICE_OUTPUT_PER_M ?? '2.50'),
    maxSteps: int('LLM_MAX_STEPS', 10),
    temperature: Number(process.env.LLM_TEMPERATURE ?? '0.2'),
  },
} as const;
