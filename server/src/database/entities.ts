import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { Diet, VegType } from '../guardrails/policy';

/** Postgres NUMERIC comes back as a string; convert to number at the edge. */
const numeric = { to: (v?: number | null) => v, from: (v?: string | null) => (v == null ? v : Number(v)) };

// ---------- Users & auth ----------

@Entity('users')
export class UserEntity {
  @PrimaryGeneratedColumn('uuid') id: string;
  /** Stored lower-cased; uniqueness is case-insensitive by construction. */
  @Index({ unique: true }) @Column({ type: 'text' }) email: string;
  @Column({ name: 'password_hash', type: 'text' }) passwordHash: string;
  @Column({ type: 'text' }) name: string;

  // Profile (1:1 with the user, so it lives on the same row)
  @Column({ type: 'text' }) diet: Diet;
  @Column({ type: 'text', array: true, default: () => "'{}'" }) allergens: string[];
  @Column({ type: 'text' }) city: string;
  @Column({ type: 'text', nullable: true }) locality: string | null;
  @Column({ name: 'address_line', type: 'text' }) addressLine: string;
  @Column({ type: 'double precision' }) lat: number;
  @Column({ type: 'double precision' }) lng: number;
  /** Default budget per order in rupees; null means no budget. */
  @Column({ name: 'default_budget', type: 'integer', nullable: true }) defaultBudget: number | null;
  @Column({ name: 'is_eval_user', type: 'boolean', default: false }) isEvalUser: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt: Date;
}

export type TokenKind = 'session' | 'mcp' | 'eval' | 'oauth_access' | 'oauth_refresh';

/** Opaque bearer tokens. Only a SHA-256 hash is stored; the raw token is shown once. */
@Entity('api_tokens')
export class ApiTokenEntity {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column({ name: 'user_id', type: 'uuid' }) userId: string;
  @ManyToOne(() => UserEntity, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'user_id' }) user?: UserEntity;
  @Index({ unique: true }) @Column({ name: 'token_hash', type: 'text' }) tokenHash: string;
  @Column({ type: 'text' }) kind: TokenKind;
  @Column({ type: 'text', default: '' }) label: string;
  /** Set for OAuth tokens: the registered client they were issued to. */
  @Column({ name: 'client_id', type: 'text', nullable: true }) clientId: string | null;
  @Column({ type: 'text', array: true, default: () => "'{}'" }) scopes: string[];
  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true }) expiresAt: Date | null;
  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true }) revokedAt: Date | null;
  @Column({ name: 'last_used_at', type: 'timestamptz', nullable: true }) lastUsedAt: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
}

// ---------- Catalogue (seeded from the dataset, ids kept as-is) ----------

@Entity('restaurants')
export class RestaurantEntity {
  @PrimaryColumn({ type: 'text' }) id: string;
  @Column({ type: 'text' }) name: string;
  @Index() @Column({ type: 'text' }) city: string;
  @Column({ type: 'text' }) cuisine: string;
  /** Raw, untrusted text from the dataset. Never sent to an LLM without sanitizeUntrustedText(). */
  @Column({ type: 'text' }) description: string;
  @Column({ type: 'double precision' }) lat: number;
  @Column({ type: 'double precision' }) lng: number;
  @Column({ type: 'numeric', precision: 2, scale: 1, transformer: numeric }) rating: number;
  @Column({ name: 'open_hours', type: 'text' }) openHours: string;
  @Column({ name: 'is_open', type: 'boolean' }) isOpen: boolean;
  @Column({ name: 'price_band', type: 'smallint' }) priceBand: number;
  @OneToMany(() => DishEntity, (d) => d.restaurant) dishes?: DishEntity[];
}

@Entity('dishes')
export class DishEntity {
  @PrimaryColumn({ type: 'text' }) id: string;
  @Index() @Column({ name: 'restaurant_id', type: 'text' }) restaurantId: string;
  @ManyToOne(() => RestaurantEntity, (r) => r.dishes) @JoinColumn({ name: 'restaurant_id' }) restaurant?: RestaurantEntity;
  @Column({ type: 'text' }) name: string;
  @Column({ name: 'veg_type', type: 'text' }) vegType: VegType;
  @Column({ name: 'jain_friendly', type: 'boolean' }) jainFriendly: boolean;
  @Column({ name: 'spice_level', type: 'smallint' }) spiceLevel: number;
  @Column({ type: 'text', array: true }) allergens: string[];
  /** Whole rupees. */
  @Column({ type: 'integer' }) price: number;
  @Column({ name: 'prep_minutes', type: 'integer' }) prepMinutes: number;
  @Column({ type: 'numeric', precision: 2, scale: 1, transformer: numeric }) rating: number;
}

// ---------- Cart (one active cart per user, one restaurant per cart) ----------

@Entity('carts')
export class CartEntity {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index({ unique: true }) @Column({ name: 'user_id', type: 'uuid' }) userId: string;
  @ManyToOne(() => UserEntity, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'user_id' }) user?: UserEntity;
  @Column({ name: 'restaurant_id', type: 'text', nullable: true }) restaurantId: string | null;
  @OneToMany(() => CartItemEntity, (i) => i.cart) items?: CartItemEntity[];
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt: Date;
}

@Entity('cart_items')
export class CartItemEntity {
  @PrimaryColumn({ name: 'cart_id', type: 'uuid' }) cartId: string;
  @PrimaryColumn({ name: 'dish_id', type: 'text' }) dishId: string;
  @ManyToOne(() => CartEntity, (c) => c.items, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'cart_id' }) cart?: CartEntity;
  @ManyToOne(() => DishEntity) @JoinColumn({ name: 'dish_id' }) dish?: DishEntity;
  @Column({ type: 'integer' }) quantity: number;
  @CreateDateColumn({ name: 'added_at', type: 'timestamptz' }) addedAt: Date;
}

// ---------- Confirmation ids (minted by preview_order, consumed once by place_order) ----------

export interface CartSnapshotLine {
  dishId: string;
  name: string;
  quantity: number;
  unitPrice: number;
}

@Entity('order_confirmations')
export class OrderConfirmationEntity {
  /** "cnf_" + 128 bits of randomness; unguessable and bound to one user. */
  @PrimaryColumn({ type: 'text' }) id: string;
  @Index() @Column({ name: 'user_id', type: 'uuid' }) userId: string;
  @ManyToOne(() => UserEntity, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'user_id' }) user?: UserEntity;
  @Column({ name: 'restaurant_id', type: 'text' }) restaurantId: string;
  @Column({ name: 'cart_snapshot', type: 'jsonb' }) cartSnapshot: CartSnapshotLine[];
  /** SHA-256 of the cart lines; place_order refuses if the cart changed after preview. */
  @Column({ name: 'cart_hash', type: 'text' }) cartHash: string;
  @Column({ type: 'integer' }) total: number;
  @Column({ name: 'requires_extra_confirmation', type: 'boolean' }) requiresExtraConfirmation: boolean;
  @Column({ name: 'extra_confirmation_reasons', type: 'text', array: true, default: () => "'{}'" }) extraConfirmationReasons: string[];
  @Column({ name: 'expires_at', type: 'timestamptz' }) expiresAt: Date;
  @Column({ name: 'used_at', type: 'timestamptz', nullable: true }) usedAt: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
}

// ---------- Orders ----------

export const ORDER_STATUSES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

@Entity('orders')
export class OrderEntity {
  @PrimaryColumn({ type: 'text' }) id: string;
  @Index() @Column({ name: 'user_id', type: 'uuid' }) userId: string;
  @ManyToOne(() => UserEntity, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'user_id' }) user?: UserEntity;
  @Column({ name: 'restaurant_id', type: 'text' }) restaurantId: string;
  @ManyToOne(() => RestaurantEntity) @JoinColumn({ name: 'restaurant_id' }) restaurant?: RestaurantEntity;
  @Index({ unique: true }) @Column({ name: 'confirmation_id', type: 'text' }) confirmationId: string;
  @Index() @Column({ type: 'text' }) status: OrderStatus;
  @Column({ type: 'integer' }) total: number;
  @Column({ name: 'delivery_address', type: 'text' }) deliveryAddress: string;
  @Column({ name: 'eta_minutes', type: 'integer' }) etaMinutes: number;
  @Column({ name: 'prep_minutes', type: 'integer' }) prepMinutes: number;
  @Column({ name: 'travel_minutes', type: 'integer' }) travelMinutes: number;
  /** When the simulator should move this order to its next status; null when terminal. */
  @Index() @Column({ name: 'next_transition_at', type: 'timestamptz', nullable: true }) nextTransitionAt: Date | null;
  @Column({ name: 'cancel_reason', type: 'text', nullable: true }) cancelReason: string | null;
  @CreateDateColumn({ name: 'placed_at', type: 'timestamptz' }) placedAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt: Date;
  @OneToMany(() => OrderItemEntity, (i) => i.order) items?: OrderItemEntity[];
  @OneToMany(() => OrderEventEntity, (e) => e.order) events?: OrderEventEntity[];
}

/** Line items are snapshotted (name, price) so later menu changes never rewrite history. */
@Entity('order_items')
export class OrderItemEntity {
  @PrimaryColumn({ name: 'order_id', type: 'text' }) orderId: string;
  @PrimaryColumn({ name: 'dish_id', type: 'text' }) dishId: string;
  @ManyToOne(() => OrderEntity, (o) => o.items, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'order_id' }) order?: OrderEntity;
  @Column({ type: 'text' }) name: string;
  @Column({ name: 'unit_price', type: 'integer' }) unitPrice: number;
  @Column({ type: 'integer' }) quantity: number;
}

@Entity('order_events')
export class OrderEventEntity {
  @PrimaryGeneratedColumn('increment') id: number;
  @Index() @Column({ name: 'order_id', type: 'text' }) orderId: string;
  @ManyToOne(() => OrderEntity, (o) => o.events, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'order_id' }) order?: OrderEntity;
  @Column({ type: 'text' }) status: OrderStatus;
  @Column({ type: 'text', nullable: true }) note: string | null;
  @CreateDateColumn({ name: 'at', type: 'timestamptz' }) at: Date;
}

// ---------- Genie conversations ----------

export interface ConversationState {
  /** Set when preview_order returns; cleared by any cart change or a placed order. */
  pendingConfirmation: null | {
    confirmationId: string;
    total: number;
    requiresExtraConfirmation: boolean;
    previewTurn: number;
    /** Distinct user turns after the preview that were an explicit "yes". */
    userYesTurns: number[];
  };
  turn: number;
}

@Entity('conversations')
export class ConversationEntity {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column({ name: 'user_id', type: 'uuid' }) userId: string;
  @ManyToOne(() => UserEntity, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'user_id' }) user?: UserEntity;
  @Column({ type: 'text', default: 'New chat' }) title: string;
  /** OpenAI-format messages (system prompt excluded; it is rebuilt each turn). */
  @Column({ type: 'jsonb', default: () => "'[]'" }) messages: unknown[];
  /** UI transcript: user/assistant text plus tool-call trace, for reloading the chat. */
  @Column({ type: 'jsonb', default: () => "'[]'" }) transcript: unknown[];
  @Column({ type: 'jsonb' }) state: ConversationState;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt: Date;
}

// ---------- OAuth 2.1 (MCP authorization) ----------

@Entity('oauth_clients')
export class OAuthClientEntity {
  @PrimaryColumn({ name: 'client_id', type: 'text' }) clientId: string;
  @Column({ name: 'client_name', type: 'text', nullable: true }) clientName: string | null;
  /** The full RFC 7591 client information as registered. */
  @Column({ type: 'jsonb' }) info: Record<string, unknown>;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
}

@Entity('oauth_requests')
export class OAuthRequestEntity {
  @PrimaryColumn({ type: 'text' }) id: string;
  @Column({ name: 'client_id', type: 'text' }) clientId: string;
  @Column({ name: 'redirect_uri', type: 'text' }) redirectUri: string;
  @Column({ name: 'code_challenge', type: 'text' }) codeChallenge: string;
  @Column({ type: 'text', nullable: true }) state: string | null;
  @Column({ type: 'text', array: true, default: () => "'{}'" }) scopes: string[];
  @Column({ type: 'text', nullable: true }) resource: string | null;
  @Column({ name: 'expires_at', type: 'timestamptz' }) expiresAt: Date;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
}

@Entity('oauth_codes')
export class OAuthCodeEntity {
  @PrimaryColumn({ name: 'code_hash', type: 'text' }) codeHash: string;
  @Column({ name: 'client_id', type: 'text' }) clientId: string;
  @Column({ name: 'user_id', type: 'uuid' }) userId: string;
  @Column({ name: 'code_challenge', type: 'text' }) codeChallenge: string;
  @Column({ name: 'redirect_uri', type: 'text' }) redirectUri: string;
  @Column({ type: 'text', array: true, default: () => "'{}'" }) scopes: string[];
  @Column({ type: 'text', nullable: true }) resource: string | null;
  @Column({ name: 'expires_at', type: 'timestamptz' }) expiresAt: Date;
  @Column({ name: 'used_at', type: 'timestamptz', nullable: true }) usedAt: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
}

// ---------- Group orders ----------

export type GroupOrderStatus = 'OPEN' | 'LOCKED' | 'CHECKED_OUT' | 'CANCELLED';

@Entity('group_orders')
export class GroupOrderEntity {
  /** Unguessable share code; possession of the link is what lets friends add dishes. */
  @PrimaryColumn({ type: 'text' }) id: string;
  @Column({ name: 'host_user_id', type: 'uuid' }) hostUserId: string;
  @Column({ name: 'restaurant_id', type: 'text' }) restaurantId: string;
  @Column({ type: 'text' }) status: GroupOrderStatus;
  @Column({ type: 'text', nullable: true }) note: string | null;
  @Column({ name: 'expires_at', type: 'timestamptz' }) expiresAt: Date;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt: Date;
}

@Entity('group_order_items')
export class GroupOrderItemEntity {
  @PrimaryGeneratedColumn('increment') id: number;
  @Column({ name: 'group_id', type: 'text' }) groupId: string;
  @Column({ name: 'participant_name', type: 'text' }) participantName: string;
  /** Random per-browser key so a friend can edit only their own lines. */
  @Column({ name: 'participant_key', type: 'text' }) participantKey: string;
  @Column({ name: 'dish_id', type: 'text' }) dishId: string;
  @Column({ type: 'integer' }) quantity: number;
  @CreateDateColumn({ name: 'added_at', type: 'timestamptz' }) addedAt: Date;
}

export const ALL_ENTITIES = [
  OAuthClientEntity,
  OAuthRequestEntity,
  OAuthCodeEntity,
  GroupOrderEntity,
  GroupOrderItemEntity,
  UserEntity,
  ApiTokenEntity,
  RestaurantEntity,
  DishEntity,
  CartEntity,
  CartItemEntity,
  OrderConfirmationEntity,
  OrderEntity,
  OrderItemEntity,
  OrderEventEntity,
  ConversationEntity,
];
