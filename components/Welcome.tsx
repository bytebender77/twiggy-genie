'use client';

import { useState } from 'react';
import { api, type User } from './api';
import { ContactFields, emptyProfile, FoodFields } from './Profile';

type Mode = 'demo' | 'signup' | 'login';
const TABS: [Mode, string][] = [['demo', 'Try it now'], ['signup', 'Sign up'], ['login', 'Log in']];
const SUBMIT: Record<Mode, string> = { demo: 'Start chatting', signup: 'Create account', login: 'Log in' };

export function Welcome({ onSignedIn }: { onSignedIn: (u: User) => void }) {
  const [mode, setMode] = useState<Mode>('demo');
  const [form, setForm] = useState(emptyProfile);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const { diet, allergens, city, budget } = form;
    const payload = mode === 'demo' ? { diet, allergens, city, budget } : mode === 'login' ? { email, password } : { ...form, email, password };
    try {
      onSignedIn((await api<{ user: User }>(`/api/auth/${mode}`, 'POST', payload)).user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
      setBusy(false);
    }
  }

  return (
    <main className="welcome">
      <div className="pitch">
        <span className="brand">twiggy <em>genie</em></span>
        <h1>Say what you want. Eat what is safe.</h1>
        <p>“Something spicy under ₹300, in 30 minutes, no peanuts.” Genie finds it, shows you the total and waits for your yes.</p>
      </div>
      <form className="card" onSubmit={submit}>
        <div className="tabs" role="tablist">
          {TABS.map(([m, label]) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => { setMode(m); setError(''); }}>{label}</button>
          ))}
        </div>
        {mode === 'demo' && <p className="hint">No account needed. Pick how you eat and go.</p>}
        {mode !== 'demo' && (
          <>
            <label>Email<input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
            <label>Password<input type="password" required minLength={mode === 'signup' ? 8 : undefined} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          </>
        )}
        {mode === 'signup' && <ContactFields value={form} onChange={setForm} />}
        {mode !== 'login' && <FoodFields value={form} onChange={setForm} />}
        {error && <p className="warn" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{SUBMIT[mode]}</button>
      </form>
    </main>
  );
}
