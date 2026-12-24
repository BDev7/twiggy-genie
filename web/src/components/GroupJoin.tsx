import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, GroupOrder } from '../api';

function participantKey(): string {
  let k = localStorage.getItem('twiggy.participant');
  if (!k) {
    const bytes = crypto.getRandomValues(new Uint8Array(18));
    k = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('twiggy.participant', k);
  }
  return k;
}

/** Public page for friends: add dishes to someone's group order, no account needed. */
export function GroupJoin({ id }: { id: string }) {
  const [group, setGroup] = useState<GroupOrder | null>(null);
  const [name, setName] = useState(() => localStorage.getItem('twiggy.participantName') ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = participantKey();

  const load = useCallback(() => api.group(id).then(setGroup).catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load')), [id]);
  useEffect(() => {
    void load();
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [load]);

  if (error && !group) return <div className="join"><div className="card"><h2>Group order</h2><p className="error">{error}</p></div></div>;
  if (!group) return <div className="splash">🧞</div>;

  const mine = group.participants.find((p) => p.name === name.trim())?.items ?? [];
  const qty = (dishId: string) => mine.find((i) => i.dish_id === dishId)?.quantity ?? 0;
  const open = group.status === 'OPEN';

  async function setQty(dishId: string, q: number) {
    if (!name.trim()) return setError('Add your name first so everyone knows whose dish it is.');
    localStorage.setItem('twiggy.participantName', name.trim());
    setBusy(true);
    setError(null);
    try {
      setGroup(await api.setGroupItem(id, { participant_key: key, participant_name: name.trim(), dish_id: dishId, quantity: q }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not update');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="join">
      <div className="brand">twiggy<span>genie</span></div>
      <div className="card">
        <h2>{group.host_first_name}'s group order · {group.restaurant.name}</h2>
        {group.note && <p>{group.note}</p>}
        <p className="muted small">{group.rules} {open ? `Open until ${new Date(group.expires_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : `This group is ${group.status.toLowerCase().replace('_', ' ')}.`}</p>
        <div className="field">
          <label>Your name</label>
          <input value={name} maxLength={40} placeholder="e.g. Ravi" onChange={(e) => setName(e.target.value)} disabled={!open} />
        </div>
        {error && <p className="error">{error}</p>}
      </div>
      <div className="join-grid">
        <div className="card">
          <h3>Menu</h3>
          {group.menu.map((d) => (
            <div key={d.id} className="line">
              <span className={`veg-mark ${d.veg_type}`} />
              <span className="name">
                {d.name}
                <span className="muted tiny"> {'🌶'.repeat(d.spice_level)}</span>
              </span>
              <span className="amt">₹{d.price}</span>
              <span className="stepper">
                <button disabled={!open || busy || qty(d.id) === 0} onClick={() => setQty(d.id, qty(d.id) - 1)}>−</button>
                <b>{qty(d.id)}</b>
                <button disabled={!open || busy || qty(d.id) >= 20} onClick={() => setQty(d.id, qty(d.id) + 1)}>+</button>
              </span>
            </div>
          ))}
        </div>
        <div className="card">
          <h3>Everyone so far</h3>
          {group.participants.length === 0 && <p className="muted small">Nobody yet. Be first!</p>}
          {group.participants.map((p) => (
            <div key={p.name} className="person">
              <b>{p.name}</b> <span className="muted small">₹{p.subtotal}</span>
              {p.items.map((i) => (
                <div key={i.dish_id} className="small">{i.quantity}× {i.name}</div>
              ))}
            </div>
          ))}
          <div className="total"><span>Total</span><span>₹{group.total}</span></div>
        </div>
      </div>
    </div>
  );
}
