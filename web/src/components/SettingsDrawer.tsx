import { useEffect, useState } from 'react';
import { api, ApiError, Meta, User } from '../api';
import { draftToPayload, ProfileDraft, ProfileFields } from './ProfileFields';

export function SettingsDrawer({ user, meta, onClose, onUser, onLogout }: { user: User; meta: Meta; onClose: () => void; onUser: (u: User) => void; onLogout: () => void }) {
  const p = user.profile;
  const [draft, setDraft] = useState<ProfileDraft>({
    diet: p.diet,
    allergens: p.allergens,
    city: p.city,
    locality: p.locality ?? 'City centre',
    address_line: '',
    budget: p.budget ? String(p.budget) : '',
  });
  const [msg, setMsg] = useState<string | null>(null);
  const [tokens, setTokens] = useState<{ id: string; label: string; created_at: string; last_used_at: string | null }[]>([]);
  const [newToken, setNewToken] = useState<string | null>(null);
  const origin = window.location.origin;

  useEffect(() => {
    api.tokens().then((r) => setTokens(r.tokens)).catch(() => undefined);
  }, []);

  async function save() {
    try {
      const r = await api.updateProfile(draftToPayload(draft));
      onUser(r.user);
      setMsg('Saved. Genie and the MCP tools use the new profile right away.');
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : 'Could not save');
    }
  }

  async function createToken() {
    const r = await api.createToken('MCP client');
    setNewToken(r.token);
    setTokens((await api.tokens()).tokens);
  }

  const claudeConfig = JSON.stringify(
    {
      mcpServers: {
        twiggy: {
          command: 'npx',
          args: ['-y', 'mcp-remote', `${origin}/mcp`, '--header', 'Authorization:${TWIGGY_AUTH}'],
          env: { TWIGGY_AUTH: `Bearer ${newToken ?? '<your token>'}` },
        },
      },
    },
    null,
    2,
  );
  const cursorConfig = JSON.stringify({ mcpServers: { twiggy: { url: `${origin}/mcp`, headers: { Authorization: `Bearer ${newToken ?? '<your token>'}` } } } }, null, 2);

  return (
    <div className="drawer-wrap" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="card-head">
          <h2>Profile</h2>
          <button className="ghost" onClick={onClose}>
            ✕
          </button>
        </div>
        <p className="muted small">{user.email}</p>
        <ProfileFields meta={meta} value={draft} onChange={setDraft} />
        <button className="primary" onClick={save}>
          Save profile
        </button>
        {msg && <p className="small">{msg}</p>}

        <h2 className="mt">Use Twiggy from Claude, Cursor or any MCP client</h2>
        <p className="small muted">
          Endpoint <code>{origin}/mcp</code> (Streamable HTTP, OAuth 2.1 or bearer token).
        </p>
        <details open>
          <summary>Claude (web or desktop): add as a custom connector</summary>
          <p className="small">
            Settings → Connectors → <b>Add custom connector</b> → URL <code>{origin}/mcp</code>. Claude opens a Twiggy sign-in page; approve it and
            you're connected. No token to copy.
          </p>
        </details>
        <p className="small muted">For clients without OAuth, use a personal token:</p>
        <button className="primary" onClick={createToken}>
          Create MCP token
        </button>
        {newToken && (
          <div className="token">
            <code>{newToken}</code>
            <button className="link" onClick={() => navigator.clipboard.writeText(newToken)}>
              Copy
            </button>
            <p className="tiny muted">Shown once. Treat it like a password.</p>
          </div>
        )}
        <details>
          <summary>Claude Desktop (claude_desktop_config.json)</summary>
          <pre>{claudeConfig}</pre>
        </details>
        <details>
          <summary>Cursor (.cursor/mcp.json)</summary>
          <pre>{cursorConfig}</pre>
        </details>
        <details>
          <summary>MCP Inspector</summary>
          <pre>{`npx @modelcontextprotocol/inspector\n# Transport: Streamable HTTP\n# URL: ${origin}/mcp\n# Header: Authorization: Bearer <token>`}</pre>
        </details>
        {tokens.length > 0 && (
          <div className="tokens">
            {tokens.map((t) => (
              <div key={t.id} className="line">
                <span className="name small">
                  {t.label} · created {new Date(t.created_at).toLocaleDateString()}
                  {t.last_used_at ? ` · used ${new Date(t.last_used_at).toLocaleString()}` : ' · never used'}
                </span>
                <button className="link small" onClick={async () => (await api.revokeToken(t.id), setTokens((await api.tokens()).tokens))}>
                  Revoke
                </button>
              </div>
            ))}
          </div>
        )}
        <button className="ghost mt" onClick={onLogout}>
          Log out
        </button>
      </div>
    </div>
  );
}
