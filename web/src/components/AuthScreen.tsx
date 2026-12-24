import { FormEvent, useState } from 'react';
import { api, ApiError, Meta, User } from '../api';
import { draftToPayload, ProfileDraft, ProfileFields } from './ProfileFields';

export function AuthScreen({ meta, onAuthed }: { meta: Meta; onAuthed: (u: User) => void }) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [profile, setProfile] = useState<ProfileDraft>({ diet: 'veg', allergens: [], city: 'Bengaluru', locality: 'Koramangala', address_line: '', budget: '500' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const r = mode === 'login' ? await api.login(email, password) : await api.signup({ email, password, name, ...draftToPayload(profile) });
      onAuthed(r.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <div className="auth-hero">
        <div className="brand big">
          twiggy<span>genie</span>
        </div>
        <p className="tagline">Say what you're craving. Genie finds it, checks it against your diet and allergies, and orders only when you say yes.</p>
        <ul className="promises">
          <li>
            <b>Never</b> adds a dish with your allergen
          </li>
          <li>
            <b>Always</b> shows a preview and waits for “yes”
          </li>
          <li>
            Works in <b>Claude, Cursor</b> or any MCP client
          </li>
        </ul>
      </div>
      <form className="card auth-card" onSubmit={submit}>
        <div className="tabs">
          <button type="button" className={mode === 'login' ? 'on' : ''} onClick={() => setMode('login')}>
            Log in
          </button>
          <button type="button" className={mode === 'signup' ? 'on' : ''} onClick={() => setMode('signup')}>
            Sign up
          </button>
        </div>
        {mode === 'signup' && (
          <div className="field">
            <label>Name</label>
            <input required value={name} onChange={(e) => setName(e.target.value)} />
          </div>
        )}
        <div className="field">
          <label>Email</label>
          <input required type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="field">
          <label>Password</label>
          <input required type="password" minLength={mode === 'signup' ? 8 : 1} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {mode === 'signup' && <ProfileFields meta={meta} value={profile} onChange={setProfile} />}
        {error && <div className="error">{error}</div>}
        <button className="primary" disabled={busy}>
          {busy ? '…' : mode === 'login' ? 'Log in' : 'Create account'}
        </button>
      </form>
    </div>
  );
}
