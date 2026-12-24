import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 1. OAuth 2.1 for MCP clients (Claude "custom connector", any spec-compliant client):
 *    registered clients, pending authorisation requests, single-use authorisation codes.
 *    Access and refresh tokens reuse api_tokens (hashed), with new kinds and a client binding.
 * 2. Group orders: a host shares a link, friends add dishes, the host checks out.
 */
export class OauthAndGroups1766600000000 implements MigrationInterface {
  name = 'OauthAndGroups1766600000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE api_tokens DROP CONSTRAINT IF EXISTS api_tokens_kind_check;
      ALTER TABLE api_tokens ADD CONSTRAINT api_tokens_kind_check
        CHECK (kind IN ('session','mcp','eval','oauth_access','oauth_refresh'));
      ALTER TABLE api_tokens ADD COLUMN client_id text;
      ALTER TABLE api_tokens ADD COLUMN scopes text[] NOT NULL DEFAULT '{}';

      CREATE TABLE oauth_clients (
        client_id text PRIMARY KEY,
        client_name text,
        info jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE oauth_requests (
        id text PRIMARY KEY,
        client_id text NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
        redirect_uri text NOT NULL,
        code_challenge text NOT NULL,
        state text,
        scopes text[] NOT NULL DEFAULT '{}',
        resource text,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE oauth_codes (
        code_hash text PRIMARY KEY,
        client_id text NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        code_challenge text NOT NULL,
        redirect_uri text NOT NULL,
        scopes text[] NOT NULL DEFAULT '{}',
        resource text,
        expires_at timestamptz NOT NULL,
        used_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE group_orders (
        id text PRIMARY KEY,
        host_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        restaurant_id text NOT NULL REFERENCES restaurants(id),
        status text NOT NULL CHECK (status IN ('OPEN','LOCKED','CHECKED_OUT','CANCELLED')),
        note text,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX group_orders_host_idx ON group_orders (host_user_id, created_at DESC);

      CREATE TABLE group_order_items (
        id serial PRIMARY KEY,
        group_id text NOT NULL REFERENCES group_orders(id) ON DELETE CASCADE,
        participant_name text NOT NULL,
        participant_key text NOT NULL,
        dish_id text NOT NULL REFERENCES dishes(id),
        quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 20),
        added_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (group_id, participant_key, dish_id)
      );
      CREATE INDEX group_order_items_group_idx ON group_order_items (group_id);
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`
      DROP TABLE IF EXISTS group_order_items, group_orders, oauth_codes, oauth_requests, oauth_clients CASCADE;
      ALTER TABLE api_tokens DROP COLUMN IF EXISTS client_id, DROP COLUMN IF EXISTS scopes;
      ALTER TABLE api_tokens DROP CONSTRAINT IF EXISTS api_tokens_kind_check;
      ALTER TABLE api_tokens ADD CONSTRAINT api_tokens_kind_check CHECK (kind IN ('session','mcp','eval'));
    `);
  }
}
