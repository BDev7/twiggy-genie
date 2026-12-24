import type { ConversationState } from '../database/entities';

/**
 * The confirmation gate. This is the reason "the confirmation id lives in code":
 * the LLM can *ask* to call place_order whenever it likes, but this module decides,
 * from facts the model can't fake (which tool results came back, what the user typed
 * and in which turn), whether that call is allowed to reach the server.
 *
 * Rules:
 *  - place_order needs a preview_order result in this conversation, for the current cart.
 *  - The user must have said an explicit "yes" in a turn *after* that preview, and the
 *    current message must be that yes. A "yes" typed together with the original request
 *    never counts, so the user always sees a preview first.
 *  - Above ₹2,000 (or over budget) it needs two separate yes turns.
 *  - Any cart change throws the pending preview away.
 *  - The confirmation id comes from the gate, not from the model's arguments.
 */

const NEGATIVE = /\b(no|nope|nah|not|don'?t|do not|cancel|wait|stop|hold|nahi|nahin|mat|change|instead|but|actually|remove|swap|replace|add|another|different|else|later)\b/;
const AFFIRMATIVE =
  /^(y|ya|yes|yeah|yep|yup|yess+|sure|ok|okay|okk+|confirm|confirmed|go ahead|go for it|place it|place the order|place order|please place|order it|do it|proceed|done|absolutely|definitely|correct|right|perfect|sounds good|looks good|haan|haa|ha|han|haanji|haan ji|ji|ji haan|theek hai|thik hai|thik h|kar do|order kar do|place kar do|chalega|bilkul)\b/;

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^a-z0-9'\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A short, unambiguous yes. "yes but make it two" is not a yes; it's an edit. */
export function isAffirmative(text: string): boolean {
  const t = normalize(text);
  if (!t || t.split(' ').length > 8) return false;
  return AFFIRMATIVE.test(t) && !NEGATIVE.test(t);
}

export function mentionsCancel(text: string): boolean {
  return /\b(cancel|cancell?ation|radd|band karo|nahi chahiye)\b/.test(normalize(text));
}

export function initialState(): ConversationState {
  return { pendingConfirmation: null, turn: 0 };
}

export type GateDecision = { allowed: true; args: Record<string, unknown> } | { allowed: false; reason: string };

export class ConfirmationGate {
  constructor(
    private readonly state: ConversationState & { cancelIntentTurn?: number },
    private readonly turn: number,
  ) {}

  /** Called once per user message, before the model runs. */
  onUserMessage(text: string): void {
    const p = this.state.pendingConfirmation;
    if (p && this.turn > p.previewTurn && isAffirmative(text) && !p.userYesTurns.includes(this.turn)) {
      p.userYesTurns.push(this.turn);
    }
    if (mentionsCancel(text)) this.state.cancelIntentTurn = this.turn;
  }

  beforeTool(name: string, args: Record<string, unknown>): GateDecision {
    if (name === 'place_order') return this.checkPlaceOrder(args);
    if (name === 'cancel_order') {
      const t = this.state.cancelIntentTurn;
      if (t === undefined || t < this.turn - 1) {
        return { allowed: false, reason: 'The user has not asked to cancel. Only cancel when the user asks to, and confirm which order.' };
      }
    }
    return { allowed: true, args };
  }

  private checkPlaceOrder(_args: Record<string, unknown>): GateDecision {
    const p = this.state.pendingConfirmation;
    if (!p) {
      return {
        allowed: false,
        reason: 'BLOCKED: no confirmed preview. Call preview_order, show the cart preview to the user, and wait for them to reply "yes" before placing the order.',
      };
    }
    const yesNow = p.userYesTurns.includes(this.turn);
    if (!yesNow) {
      return {
        allowed: false,
        reason: `BLOCKED: the user has not said "yes" to the preview (total ₹${p.total}). Show the preview and ask "Shall I place this order?", then end your turn.`,
      };
    }
    const needed = p.requiresExtraConfirmation ? 2 : 1;
    if (p.userYesTurns.length < needed) {
      return {
        allowed: false,
        reason: `BLOCKED: this order (₹${p.total}) needs a second confirmation. Tell the user the total is high (above ₹2,000 or over their budget) and ask them to confirm once more, then end your turn.`,
      };
    }
    // The id the user actually saw, not whatever the model typed.
    return {
      allowed: true,
      args: { confirmation_id: p.confirmationId, ...(p.requiresExtraConfirmation ? { extra_confirmation: true } : {}) },
    };
  }

  /** Update state from what the server actually returned. */
  afterTool(name: string, ok: boolean, data: Record<string, unknown> | null): void {
    if (name === 'add_to_cart' && ok) this.state.pendingConfirmation = null;
    if (name === 'preview_order' && ok && data) {
      this.state.pendingConfirmation = {
        confirmationId: String(data.confirmation_id),
        total: Number(data.total),
        requiresExtraConfirmation: Boolean(data.requires_extra_confirmation),
        previewTurn: this.turn,
        userYesTurns: [],
      };
    }
    if (name === 'place_order') {
      const code = data && typeof data.error === 'string' ? data.error : null;
      if (ok || code === 'CART_CHANGED' || code === 'CONFIRMATION_EXPIRED' || code === 'CONFIRMATION_USED' || code === 'CONFIRMATION_INVALID') {
        this.state.pendingConfirmation = null;
      }
    }
  }
}
