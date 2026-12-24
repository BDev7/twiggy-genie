import { useEffect, useState } from 'react';
import { api, Meta, User } from './api';
import { AuthScreen } from './components/AuthScreen';
import { GenieApp } from './components/GenieApp';
import { GroupJoin } from './components/GroupJoin';

export function App() {
  // Public group-order link: works without an account.
  const groupMatch = /^\/g\/([\w-]+)\/?$/.exec(window.location.pathname);
  if (groupMatch) return <GroupJoin id={groupMatch[1]} />;
  return <MainApp />;
}

function MainApp() {
  const [user, setUser] = useState<User | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    api.meta().then(setMeta).catch(() => undefined);
    api
      .me()
      .then((r) => setUser(r.user))
      .catch(() => setUser(null))
      .finally(() => setChecking(false));
  }, []);

  if (checking || !meta) return <div className="splash">🧞</div>;
  if (!user) return <AuthScreen meta={meta} onAuthed={setUser} />;
  return (
    <GenieApp
      user={user}
      meta={meta}
      onUser={setUser}
      onLogout={async () => {
        await api.logout().catch(() => undefined);
        setUser(null);
      }}
    />
  );
}
