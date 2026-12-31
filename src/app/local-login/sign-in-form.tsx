'use client';

import { useEffect, useState, type FormEvent } from 'react';

export function LocalLoginForm() {
  const [email, setEmail] = useState('owner@bump.local');
  const [password, setPassword] = useState('BumpLocal123!');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const returnTo = new URLSearchParams(window.location.search).get('returnTo');
      const response = await fetch('/api/local/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, returnTo }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to sign in');
      window.location.assign(result.returnTo);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to sign in');
      setBusy(false);
    }
  }
  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
      <form onSubmit={submit} className="w-full max-w-md space-y-5 rounded-2xl border bg-card p-8 shadow-sm">
        <div><p className="text-sm text-muted-foreground">Bump · Local development</p><h1 className="mt-2 text-2xl font-semibold">Sign in to your local workspace</h1></div>
        <label className="block space-y-2"><span>Email</span><select aria-label="Email" value={email} disabled={!hydrated} onChange={(event) => setEmail(event.target.value)} className="w-full rounded-md border bg-background p-3">
          {['owner', 'editor', 'viewer'].map((role) => <option key={role} value={`${role}@bump.local`}>{role}@bump.local</option>)}
        </select></label>
        <label className="block space-y-2"><span>Password</span><input aria-label="Password" type="password" value={password} disabled={!hydrated} onChange={(event) => setPassword(event.target.value)} className="w-full rounded-md border bg-background p-3" /></label>
        <p className="text-sm text-muted-foreground">Development accounts use BumpLocal123!. Each account retains its workspace permissions.</p>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <button disabled={!hydrated || busy} className="w-full rounded-md bg-primary p-3 font-medium text-primary-foreground disabled:opacity-50">{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </main>
  );
}
