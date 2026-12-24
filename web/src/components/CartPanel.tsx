import type { Cart, Preview } from '../api';

function vegMark(v?: string) {
  return <span className={`veg-mark ${v === 'veg' ? 'veg' : v === 'egg' ? 'egg' : 'nonveg'}`} title={v} />;
}

export function CartPanel({
  cart,
  preview,
  busy,
  threshold,
  onConfirm,
  onClear,
}: {
  cart: Cart | null;
  preview: Preview | null;
  busy: boolean;
  threshold: number;
  onConfirm: () => void;
  onClear: () => void;
}) {
  const empty = !cart || cart.items.length === 0;
  return (
    <div className="card cart">
      <div className="card-head">
        <h3>Cart</h3>
        {!empty && (
          <button className="link" onClick={onClear} disabled={busy}>
            Clear
          </button>
        )}
      </div>
      {empty ? (
        <p className="muted small">Empty. Ask Genie for something and it will show up here live.</p>
      ) : (
        <>
          <div className="rest">{cart.restaurant?.name}</div>
          {cart.items.map((i) => (
            <div key={i.dish_id} className="line">
              {vegMark(i.veg_type)}
              <span className="qty">{i.quantity}×</span>
              <span className="name">{i.name}</span>
              <span className="amt">₹{i.line_total}</span>
            </div>
          ))}
          <div className="total">
            <span>Total</span>
            <span>₹{cart.total}</span>
          </div>
          <div className="muted small">
            ETA ~{cart.eta_minutes} min · to {cart.delivery_address}
          </div>
          {cart.over_budget && <div className="warn small">Over your ₹{cart.budget} budget</div>}
          {cart.total > threshold && <div className="warn small">Above ₹{threshold}: needs a second confirmation</div>}
          {cart.warnings.map((w) => (
            <div key={w} className="warn small">
              {w}
            </div>
          ))}
        </>
      )}
      {preview && (
        <div className="preview">
          <div className="preview-title">Ready to order</div>
          <div className="small">
            {preview.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')} · <b>₹{preview.total}</b> · ~{preview.eta_minutes} min
          </div>
          {preview.requires_extra_confirmation && <div className="warn small">{preview.extra_confirmation_reasons.join(' ')} You'll be asked twice.</div>}
          <button className="primary full" disabled={busy} onClick={onConfirm}>
            Yes, place it
          </button>
        </div>
      )}
    </div>
  );
}
