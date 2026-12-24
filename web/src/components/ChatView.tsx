import { FormEvent, useEffect, useRef, useState } from 'react';

export interface ToolTrace {
  id: string;
  name: string;
  args: Record<string, unknown>;
  ok?: boolean;
  blocked?: boolean;
  ms?: number;
  result?: unknown;
}
export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  tools?: ToolTrace[];
  streaming?: boolean;
  error?: string;
  stats?: { tools: number; ms: number; cost: number };
}

const ICON: Record<string, string> = {
  search_restaurants: '🔎',
  get_menu: '📜',
  add_to_cart: '🛒',
  view_cart: '🧺',
  preview_order: '🧾',
  place_order: '✅',
  track_order: '🛵',
  cancel_order: '✖️',
};

function suggestions(): string[] {
  const h = new Date().getHours();
  const meal = h < 11 ? 'breakfast' : h < 16 ? 'lunch' : h < 19 ? 'snack' : 'dinner';
  return [
    'Something spicy under ₹300 that arrives in 30 minutes',
    `A light ${meal} under ₹250`,
    'Chicken biryani for two',
    'My usual, please',
  ];
}

/** Very small markdown: **bold**, bullet lines, line breaks. Text is escaped by React. */
function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split('\n').map((line, i) => {
        const bullet = /^\s*[-*•]\s+/.test(line);
        const parts = line.replace(/^\s*[-*•]\s+/, '').split(/(\*\*[^*]+\*\*)/g);
        const content = parts.map((p, j) => (p.startsWith('**') && p.endsWith('**') ? <b key={j}>{p.slice(2, -2)}</b> : <span key={j}>{p}</span>));
        return bullet ? (
          <div key={i} className="li">
            {content}
          </div>
        ) : (
          <div key={i} className={line.trim() ? 'p' : 'gap'}>
            {content}
          </div>
        );
      })}
    </>
  );
}

function argSummary(t: ToolTrace): string {
  const a = t.args ?? {};
  if (t.name === 'search_restaurants') return Object.entries(a).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('|') : v}`).join(' ');
  if (t.name === 'add_to_cart') return `${a.dish_id}${a.quantity !== undefined ? ` ×${a.quantity}` : ''}${a.mode === 'set' ? ' (set)' : ''}`;
  if (t.name === 'get_menu') return String(a.restaurant_id ?? '');
  if (t.name === 'track_order' || t.name === 'cancel_order') return String(a.order_id ?? 'latest');
  return '';
}

function ToolChip({ t }: { t: ToolTrace }) {
  const [open, setOpen] = useState(false);
  const state = t.ok === undefined ? 'running' : t.blocked ? 'blocked' : t.ok ? 'ok' : 'err';
  const err = !t.ok && t.result && typeof t.result === 'object' ? (t.result as { error?: string; message?: string }) : null;
  return (
    <div className={`tool ${state}`}>
      <button className="tool-head" onClick={() => setOpen((o) => !o)}>
        <span>{ICON[t.name] ?? '🔧'}</span>
        <code>{t.name}</code>
        <span className="tool-args">{argSummary(t)}</span>
        <span className="tool-meta">{state === 'running' ? '…' : state === 'blocked' ? 'blocked by Genie' : err ? err.error : `${t.ms ?? 0}ms`}</span>
      </button>
      {open && (
        <pre className="tool-body">
          {JSON.stringify({ args: t.args, result: t.result }, null, 2).slice(0, 4000)}
        </pre>
      )}
    </div>
  );
}

type SR = { start: () => void; stop: () => void; lang: string; interimResults: boolean; onresult: (e: any) => void; onend: () => void };

export function ChatView({ messages, busy, onSend, userName }: { messages: ChatMessage[]; busy: boolean; onSend: (t: string) => void; userName: string }) {
  const [input, setInput] = useState('');
  const [listening, setListening] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const recRef = useRef<SR | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages]);

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (!input.trim()) return;
    onSend(input);
    setInput('');
  };

  // Bonus: voice input via the browser's speech recognition (Chrome/Edge/Safari).
  const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
  const toggleMic = () => {
    if (listening) return recRef.current?.stop();
    const rec: SR = new Recognition();
    rec.lang = 'en-IN';
    rec.interimResults = true;
    rec.onresult = (e: any) => setInput(Array.from(e.results).map((r: any) => r[0].transcript).join(''));
    rec.onend = () => setListening(false);
    recRef.current = rec;
    setListening(true);
    rec.start();
  };

  return (
    <section className="chat">
      <div className="messages">
        {messages.length === 0 && (
          <div className="empty">
            <div className="lamp">🧞</div>
            <h1>What are you craving, {userName.split(' ')[0]}?</h1>
            <p>Tell me in your own words. I'll respect your diet and allergies, show you the cart, and only order when you say yes.</p>
            <div className="suggest">
              {suggestions().map((s) => (
                <button key={s} onClick={() => onSend(s)} disabled={busy}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`msg ${m.role}`}>
            {m.role === 'assistant' && m.tools && m.tools.length > 0 && (
              <div className="trace">
                {m.tools.map((t) => (
                  <ToolChip key={t.id} t={t} />
                ))}
              </div>
            )}
            {(m.text || m.streaming) && (
              <div className="bubble">
                {m.text ? <Rich text={m.text} /> : <span className="dots">thinking</span>}
              </div>
            )}
            {m.error && <div className="bubble error">{m.error}</div>}
            {m.stats && (
              <div className="stats">
                {m.stats.tools} tool call{m.stats.tools === 1 ? '' : 's'} · {(m.stats.ms / 1000).toFixed(1)}s · ${m.stats.cost.toFixed(4)}
              </div>
            )}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <form className="composer" onSubmit={submit}>
        {Recognition && (
          <button type="button" className={`mic ${listening ? 'on' : ''}`} onClick={toggleMic} title="Speak">
            🎙️
          </button>
        )}
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder={busy ? 'Genie is working…' : 'e.g. paneer something, not too spicy, under ₹350'} disabled={busy} autoFocus />
        <button className="primary" disabled={busy || !input.trim()}>
          Send
        </button>
      </form>
    </section>
  );
}
