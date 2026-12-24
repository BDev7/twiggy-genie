// Thin client for the Twiggy API. The session lives in an httpOnly cookie, so no token handling here.

export interface Profile {
  diet: string;
  allergens: string[];
  city: string;
  locality: string | null;
  address_line: string;
  budget: number | null;
}
export interface User {
  id: string;
  email: string;
  name: string;
  profile: Profile;
}
export interface Meta {
  cities: string[];
  localities: Record<string, string[]>;
  diets: string[];
  allergens: string[];
  high_value_threshold: number;
}
export interface CartLine {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type?: string;
  spice_level?: number;
}
export interface Cart {
  restaurant: { id: string; name: string; is_open: boolean } | null;
  items: CartLine[];
  item_count: number;
  total: number;
  eta_minutes: number | null;
  delivery_address: string;
  budget: number | null;
  over_budget: boolean;
  needs_extra_confirmation: boolean;
  warnings: string[];
}
export interface Preview {
  confirmation_id: string;
  restaurant: { id: string; name: string };
  items: CartLine[];
  total: number;
  eta_minutes: number;
  delivery_address: string;
  requires_extra_confirmation: boolean;
  extra_confirmation_reasons: string[];
  expires_at: string;
}
export interface Order {
  order_id: string;
  status: 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
  restaurant: { id: string; name: string };
  items: CartLine[];
  total: number;
  eta_minutes: number;
  placed_at: string;
  estimated_delivery_at: string | null;
  can_cancel: boolean;
  timeline: { status: string; at: string }[];
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'HTTP_ERROR', data.message ?? res.statusText);
  return data as T;
}

export const api = {
  meta: () => call<Meta>('GET', '/api/meta'),
  me: () => call<{ user: User }>('GET', '/api/me'),
  signup: (b: Record<string, unknown>) => call<{ user: User }>('POST', '/api/auth/signup', b),
  login: (email: string, password: string) => call<{ user: User }>('POST', '/api/auth/login', { email, password }),
  logout: () => call('POST', '/api/auth/logout'),
  updateProfile: (b: Record<string, unknown>) => call<{ user: User }>('PATCH', '/api/me/profile', b),
  cart: () => call<Cart>('GET', '/api/cart'),
  clearCart: () => call<Cart>('DELETE', '/api/cart'),
  orders: () => call<{ orders: Order[] }>('GET', '/api/orders?limit=5'),
  cancelOrder: (id: string) => call<Order>('POST', `/api/orders/${id}/cancel`, { reason: 'Cancelled from the app' }),
  tokens: () => call<{ tokens: { id: string; label: string; created_at: string; last_used_at: string | null }[] }>('GET', '/api/me/tokens'),
  createToken: (label: string) => call<{ token: string }>('POST', '/api/me/tokens', { label }),
  revokeToken: (id: string) => call('DELETE', `/api/me/tokens/${id}`),
  restaurants: () => call<{ restaurants: { id: string; name: string; cuisine: string; rating: number; fastest_eta_minutes: number }[] }>('GET', '/api/restaurants?limit=20&sort_by=rating'),
  myGroups: () => call<GroupOrder[]>('GET', '/api/group-orders'),
  createGroup: (restaurant_id: string) => call<GroupOrder>('POST', '/api/group-orders', { restaurant_id }),
  group: (id: string) => call<GroupOrder>('GET', `/api/group-orders/${id}`),
  setGroupItem: (id: string, b: { participant_key: string; participant_name: string; dish_id: string; quantity: number }) => call<GroupOrder>('POST', `/api/group-orders/${id}/items`, b),
  checkoutGroup: (id: string) => call<{ cart: Cart }>('POST', `/api/group-orders/${id}/checkout`),
  cancelGroup: (id: string) => call<GroupOrder>('DELETE', `/api/group-orders/${id}`),
  conversation: (id: string) => call<{ id: string; transcript: TranscriptEntry[] }>('GET', `/api/genie/conversations/${id}`),
};

export interface TranscriptEntry {
  role: 'user' | 'assistant';
  text: string;
  tools?: { name: string; args: unknown; ok: boolean; blocked?: boolean }[];
}

export type GenieEvent =
  | { type: 'conversation'; id: string }
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; id: string; name: string; args: Record<string, unknown> }
  | { type: 'tool_result'; id: string; name: string; ok: boolean; blocked?: boolean; result: any; ms: number }
  | { type: 'cart'; cart: Cart }
  | { type: 'preview'; preview: Preview }
  | { type: 'order'; order: Order }
  | { type: 'done'; text: string; tool_calls: number; latency_ms: number; cost_usd: number; usage: { input_tokens: number; output_tokens: number } }
  | { type: 'error'; message: string };

/** POST + read an SSE stream (EventSource can't POST). */
export async function streamChat(message: string, conversationId: string | null, onEvent: (e: GenieEvent) => void): Promise<void> {
  const res = await fetch('/api/genie/chat', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message, ...(conversationId ? { conversation_id: conversationId } : {}) }),
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data.error ?? 'HTTP_ERROR', data.message ?? 'Chat failed');
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (data) onEvent(JSON.parse(data));
    }
  }
}

export interface GroupOrder {
  id: string;
  status: 'OPEN' | 'LOCKED' | 'CHECKED_OUT' | 'CANCELLED' | 'EXPIRED';
  is_host: boolean;
  host_first_name: string;
  note: string | null;
  restaurant: { id: string; name: string; cuisine: string };
  rules: string;
  expires_at: string;
  participants: { name: string; items: { dish_id: string; name: string; quantity: number; line_total: number }[]; subtotal: number }[];
  total: number;
  menu: { id: string; name: string; price: number; veg_type: string; spice_level: number; allergens: string[] }[];
}
