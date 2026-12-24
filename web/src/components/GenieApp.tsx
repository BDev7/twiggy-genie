import { useCallback, useEffect, useRef, useState } from 'react';
import { api, Cart, Meta, Order, Preview, streamChat, User } from '../api';
import { CartPanel } from './CartPanel';
import { GroupPanel } from './GroupPanel';
import { ChatMessage, ChatView, ToolTrace } from './ChatView';
import { OrdersPanel } from './OrdersPanel';
import { SettingsDrawer } from './SettingsDrawer';

const CONV_KEY = 'twiggy.conversation';
let seq = 0;
const uid = () => `m${++seq}`;

export function GenieApp({ user, meta, onUser, onLogout }: { user: User; meta: Meta; onUser: (u: User) => void; onLogout: () => void }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(() => localStorage.getItem(CONV_KEY));
  const [cart, setCart] = useState<Cart | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [busy, setBusy] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [speak, setSpeak] = useState(false);
  const speakRef = useRef(speak);
  speakRef.current = speak;

  const refreshCart = useCallback(() => api.cart().then(setCart).catch(() => undefined), []);
  const refreshOrders = useCallback(() => api.orders().then((r) => setOrders(r.orders)).catch(() => undefined), []);

  // Initial load: cart, orders, and the previous conversation if there is one.
  useEffect(() => {
    void refreshCart();
    void refreshOrders();
    if (conversationId) {
      api
        .conversation(conversationId)
        .then((c) =>
          setMessages(
            c.transcript.map((t) => ({
              id: uid(),
              role: t.role,
              text: t.text,
              tools: (t.tools ?? []).map((x, i) => ({ id: `${i}`, name: x.name, args: x.args as Record<string, unknown>, ok: x.ok, blocked: x.blocked })),
            })),
          ),
        )
        .catch(() => {
          localStorage.removeItem(CONV_KEY);
          setConversationId(null);
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // G3: live order status over SSE.
  useEffect(() => {
    const es = new EventSource('/api/orders/stream');
    es.addEventListener('order', (ev) => {
      const o = JSON.parse((ev as MessageEvent).data) as Order;
      setOrders((prev) => [o, ...prev.filter((p) => p.order_id !== o.order_id)].slice(0, 5));
    });
    return () => es.close();
  }, []);

  const send = useCallback(
    async (text: string) => {
      const message = text.trim();
      if (!message || busy) return;
      setBusy(true);
      const assistantId = uid();
      setMessages((m) => [...m, { id: uid(), role: 'user', text: message }, { id: assistantId, role: 'assistant', text: '', tools: [], streaming: true }]);
      const patch = (fn: (m: ChatMessage) => ChatMessage) => setMessages((all) => all.map((m) => (m.id === assistantId ? fn(m) : m)));
      try {
        await streamChat(message, conversationId, (e) => {
          switch (e.type) {
            case 'conversation':
              setConversationId(e.id);
              localStorage.setItem(CONV_KEY, e.id);
              break;
            case 'text':
              patch((m) => ({ ...m, text: m.text + e.delta }));
              break;
            case 'tool_call':
              patch((m) => ({ ...m, tools: [...(m.tools ?? []), { id: e.id, name: e.name, args: e.args } as ToolTrace] }));
              break;
            case 'tool_result':
              patch((m) => ({ ...m, tools: (m.tools ?? []).map((t) => (t.id === e.id ? { ...t, ok: e.ok, blocked: e.blocked, ms: e.ms, result: e.result } : t)) }));
              break;
            case 'cart':
              setCart(e.cart);
              setPreview(null);
              break;
            case 'preview':
              setPreview(e.preview);
              break;
            case 'order':
              setPreview(null);
              void refreshCart();
              void refreshOrders();
              break;
            case 'done':
              patch((m) => ({ ...m, streaming: false, stats: { tools: e.tool_calls, ms: e.latency_ms, cost: e.cost_usd } }));
              if (speakRef.current && e.text && 'speechSynthesis' in window) {
                const u = new SpeechSynthesisUtterance(e.text.replace(/[*_#`]/g, ''));
                u.lang = 'en-IN';
                window.speechSynthesis.speak(u);
              }
              break;
            case 'error':
              patch((m) => ({ ...m, error: e.message }));
              break;
          }
        });
      } catch (err) {
        patch((m) => ({ ...m, error: (err as Error).message }));
      } finally {
        patch((m) => ({ ...m, streaming: false }));
        setBusy(false);
      }
    },
    [busy, conversationId, refreshCart, refreshOrders],
  );

  const newChat = () => {
    localStorage.removeItem(CONV_KEY);
    setConversationId(null);
    setMessages([]);
    setPreview(null);
  };

  const p = user.profile;
  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          twiggy<span>genie</span>
        </div>
        <div className="profile-pill" title="Genie and the server apply these to every search and cart action">
          <span className={`diet-dot ${p.diet}`} />
          <span>{p.diet === 'nonveg' ? 'Non-veg' : p.diet === 'jain' ? 'Jain' : p.diet === 'eggetarian' ? 'Eggetarian' : 'Veg'}</span>
          {p.allergens.length > 0 && <span className="muted">· no {p.allergens.join(', ').replace(/_/g, ' ')}</span>}
          <span className="muted">· {p.locality ?? 'City centre'}, {p.city}</span>
          {p.budget && <span className="muted">· ₹{p.budget}</span>}
        </div>
        <div className="top-actions">
          <button className="ghost" onClick={() => setSpeak((s) => !s)} title="Read replies aloud">
            {speak ? '🔊' : '🔈'}
          </button>
          <button className="ghost" onClick={newChat}>
            New chat
          </button>
          <button className="ghost" onClick={() => setSettingsOpen(true)}>
            Profile &amp; MCP
          </button>
        </div>
      </header>
      <main className="layout">
        <ChatView messages={messages} busy={busy} onSend={send} userName={user.name} />
        <aside className="side">
          <CartPanel cart={cart} preview={preview} busy={busy} threshold={meta.high_value_threshold} onConfirm={() => send('yes')} onClear={() => api.clearCart().then(setCart)} />
          <OrdersPanel orders={orders} onCancel={(id) => send(`cancel order ${id}`)} />
          <GroupPanel onCart={setCart} onAskGenie={send} />
        </aside>
      </main>
      {settingsOpen && <SettingsDrawer user={user} meta={meta} onClose={() => setSettingsOpen(false)} onUser={onUser} onLogout={onLogout} />}
    </div>
  );
}
