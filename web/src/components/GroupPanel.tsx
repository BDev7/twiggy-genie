import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, Cart, GroupOrder } from '../api';

/** Host side of group orders: start one, share the link, watch it fill up, move it to the cart. */
export function GroupPanel({ onCart, onAskGenie }: { onCart: (c: Cart) => void; onAskGenie: (text: string) => void }) {
  const [groups, setGroups] = useState<GroupOrder[]>([]);
  const [restaurants, setRestaurants] = useState<{ id: string; name: string; cuisine: string }[]>([]);
  const [pick, setPick] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const active = groups.find((g) => g.status === 'OPEN');

  const load = useCallback(() => api.myGroups().then(setGroups).catch(() => undefined), []);
  useEffect(() => {
    void load();
    api.restaurants().then((r) => {
      setRestaurants(r.restaurants);
      setPick(r.restaurants[0]?.id ?? '');
    }).catch(() => undefined);
  }, [load]);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [active, load]);

  const link = active ? `${window.location.origin}/g/${active.id}` : '';
  const act = async (fn: () => Promise<unknown>) => {
    setMsg(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : 'Something went wrong');
    }
  };

  return (
    <div className="card group">
      <div className="card-head">
        <h3>Group order</h3>
      </div>
      {!active ? (
        <>
          <p className="muted small">Share a link; friends add their dishes, you check out once.</p>
          <div className="group-start">
            <select value={pick} onChange={(e) => setPick(e.target.value)}>
              {restaurants.map((r) => (
                <option key={r.id} value={r.id}>{r.name} · {r.cuisine}</option>
              ))}
            </select>
            <button className="primary" disabled={!pick} onClick={() => act(() => api.createGroup(pick))}>Start</button>
          </div>
        </>
      ) : (
        <>
          <div className="rest">{active.restaurant.name}</div>
          <div className="token small">
            <code>{link}</code>
            <button className="link" onClick={() => navigator.clipboard.writeText(link)}>Copy link</button>
          </div>
          {active.participants.length === 0 ? (
            <p className="muted small">Waiting for friends…</p>
          ) : (
            active.participants.map((p) => (
              <div key={p.name} className="small"><b>{p.name}</b>: {p.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')}</div>
            ))
          )}
          <div className="total"><span>Group total</span><span>₹{active.total}</span></div>
          <button
            className="primary full"
            disabled={!active.participants.length}
            onClick={() =>
              act(async () => {
                const r = await api.checkoutGroup(active.id);
                onCart(r.cart);
                onAskGenie('I moved my group order into the cart. Please preview it for me.');
              })
            }
          >
            Move to my cart &amp; review
          </button>
          <button className="link small" onClick={() => act(() => api.cancelGroup(active.id))}>Cancel group</button>
        </>
      )}
      {msg && <p className="error small">{msg}</p>}
    </div>
  );
}
