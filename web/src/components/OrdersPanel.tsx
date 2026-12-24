import { useEffect, useState } from 'react';
import type { Order } from '../api';

const STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
const LABEL: Record<string, string> = { PLACED: 'Placed', ACCEPTED: 'Accepted', PREPARING: 'Cooking', OUT_FOR_DELIVERY: 'On the way', DELIVERED: 'Delivered', CANCELLED: 'Cancelled' };

function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function OrdersPanel({ orders, onCancel }: { orders: Order[]; onCancel: (id: string) => void }) {
  const now = useNow();
  if (!orders.length) return null;
  return (
    <div className="card orders">
      <div className="card-head">
        <h3>Orders</h3>
        <span className="muted small">live</span>
      </div>
      {orders.map((o) => {
        const idx = STEPS.indexOf(o.status as (typeof STEPS)[number]);
        const remaining = o.estimated_delivery_at ? Math.max(0, Math.round((new Date(o.estimated_delivery_at).getTime() - now) / 1000)) : 0;
        return (
          <div key={o.order_id} className={`order ${o.status === 'CANCELLED' ? 'cancelled' : ''}`}>
            <div className="order-top">
              <b>{o.restaurant.name}</b>
              <span className={`status s-${o.status}`}>{LABEL[o.status]}</span>
            </div>
            <div className="muted small">
              {o.order_id} · ₹{o.total}
              {o.status !== 'DELIVERED' && o.status !== 'CANCELLED' && ` · arriving in ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`}
            </div>
            {o.status !== 'CANCELLED' && (
              <div className="steps">
                {STEPS.map((s, i) => (
                  <div key={s} className={`step ${i <= idx ? 'done' : ''} ${i === idx ? 'cur' : ''}`} title={LABEL[s]} />
                ))}
              </div>
            )}
            {o.can_cancel && (
              <button className="link small" onClick={() => onCancel(o.order_id)}>
                Ask Genie to cancel
              </button>
            )}
          </div>
        );
      })}
      <p className="muted tiny">Simulated delivery runs faster than the quoted ETA.</p>
    </div>
  );
}
