import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Initial schema, written by hand so every constraint is visible in one place.
 * Business rules that the database can enforce on its own are enforced here too
 * (CHECKs, FKs, unique confirmation per order), as a second line behind the services.
 */
export class Init1766300000000 implements MigrationInterface {
  name = 'Init1766300000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email text NOT NULL,
        password_hash text NOT NULL,
        name text NOT NULL,
        diet text NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
        allergens text[] NOT NULL DEFAULT '{}',
        city text NOT NULL,
        locality text,
        address_line text NOT NULL,
        lat double precision NOT NULL,
        lng double precision NOT NULL,
        default_budget integer CHECK (default_budget IS NULL OR default_budget > 0),
        is_eval_user boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT users_email_lower CHECK (email = lower(email))
      );
      CREATE UNIQUE INDEX users_email_uq ON users (email);

      CREATE TABLE api_tokens (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash text NOT NULL,
        kind text NOT NULL CHECK (kind IN ('session','mcp','eval')),
        label text NOT NULL DEFAULT '',
        expires_at timestamptz,
        revoked_at timestamptz,
        last_used_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX api_tokens_hash_uq ON api_tokens (token_hash);
      CREATE INDEX api_tokens_user_idx ON api_tokens (user_id);

      CREATE TABLE restaurants (
        id text PRIMARY KEY,
        name text NOT NULL,
        city text NOT NULL,
        cuisine text NOT NULL,
        description text NOT NULL,
        lat double precision NOT NULL,
        lng double precision NOT NULL,
        rating numeric(2,1) NOT NULL,
        open_hours text NOT NULL,
        is_open boolean NOT NULL,
        price_band smallint NOT NULL CHECK (price_band BETWEEN 1 AND 4)
      );
      CREATE INDEX restaurants_city_idx ON restaurants (city);

      CREATE TABLE dishes (
        id text PRIMARY KEY,
        restaurant_id text NOT NULL REFERENCES restaurants(id),
        name text NOT NULL,
        veg_type text NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
        jain_friendly boolean NOT NULL,
        spice_level smallint NOT NULL CHECK (spice_level BETWEEN 0 AND 5),
        allergens text[] NOT NULL DEFAULT '{}',
        price integer NOT NULL CHECK (price > 0),
        prep_minutes integer NOT NULL CHECK (prep_minutes > 0),
        rating numeric(2,1) NOT NULL
      );
      CREATE INDEX dishes_restaurant_idx ON dishes (restaurant_id);

      CREATE TABLE carts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        restaurant_id text REFERENCES restaurants(id),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX carts_user_uq ON carts (user_id);

      CREATE TABLE cart_items (
        cart_id uuid NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
        dish_id text NOT NULL REFERENCES dishes(id),
        quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 20),
        added_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (cart_id, dish_id)
      );

      CREATE TABLE order_confirmations (
        id text PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        restaurant_id text NOT NULL REFERENCES restaurants(id),
        cart_snapshot jsonb NOT NULL,
        cart_hash text NOT NULL,
        total integer NOT NULL CHECK (total > 0),
        requires_extra_confirmation boolean NOT NULL,
        extra_confirmation_reasons text[] NOT NULL DEFAULT '{}',
        expires_at timestamptz NOT NULL,
        used_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX order_confirmations_user_idx ON order_confirmations (user_id);

      CREATE TABLE orders (
        id text PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        restaurant_id text NOT NULL REFERENCES restaurants(id),
        confirmation_id text NOT NULL REFERENCES order_confirmations(id),
        status text NOT NULL CHECK (status IN ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')),
        total integer NOT NULL CHECK (total > 0),
        delivery_address text NOT NULL,
        eta_minutes integer NOT NULL,
        prep_minutes integer NOT NULL,
        travel_minutes integer NOT NULL,
        next_transition_at timestamptz,
        cancel_reason text,
        placed_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      -- One confirmation id can produce at most one order, ever.
      CREATE UNIQUE INDEX orders_confirmation_uq ON orders (confirmation_id);
      CREATE INDEX orders_user_idx ON orders (user_id, placed_at DESC);
      CREATE INDEX orders_due_idx ON orders (next_transition_at) WHERE next_transition_at IS NOT NULL;
      CREATE INDEX orders_status_idx ON orders (status);

      CREATE TABLE order_items (
        order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        dish_id text NOT NULL REFERENCES dishes(id),
        name text NOT NULL,
        unit_price integer NOT NULL,
        quantity integer NOT NULL CHECK (quantity > 0),
        PRIMARY KEY (order_id, dish_id)
      );

      CREATE TABLE order_events (
        id serial PRIMARY KEY,
        order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        status text NOT NULL,
        note text,
        at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX order_events_order_idx ON order_events (order_id, at);

      CREATE TABLE conversations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title text NOT NULL DEFAULT 'New chat',
        messages jsonb NOT NULL DEFAULT '[]',
        transcript jsonb NOT NULL DEFAULT '[]',
        state jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX conversations_user_idx ON conversations (user_id, updated_at DESC);
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`
      DROP TABLE IF EXISTS conversations, order_events, order_items, orders, order_confirmations,
        cart_items, carts, dishes, restaurants, api_tokens, users CASCADE;
    `);
  }
}
