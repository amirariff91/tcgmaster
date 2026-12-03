import * as React from 'react';
import { authClient } from '../../lib/auth-client';

interface AuthFormProps {
  mode: 'login' | 'signup';
  redirectTo: string;
}

export function AuthForm({ mode, redirectTo }: AuthFormProps) {
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [name, setName] = React.useState('');
  const [magicLinkSent, setMagicLinkSent] = React.useState(false);
  const [error, setError] = React.useState('');
  const [loading, setLoading] = React.useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      if (mode === 'signup') {
        const res = await authClient.signUp.email({
          email,
          password,
          name: name.trim() || email.split('@')[0],
          callbackURL: redirectTo,
        });
        if (res.error) {
          setError(res.error.message || 'Sign up failed');
          return;
        }
      } else {
        const res = await authClient.signIn.email({
          email,
          password,
          callbackURL: redirectTo,
        });
        if (res.error) {
          setError(res.error.message || 'Invalid email or password');
          return;
        }
      }
      window.location.href = redirectTo;
    } catch {
      setError('Authentication request failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleMagicLink = async () => {
    if (!email.trim()) {
      setError('Enter your email first to receive a magic link.');
      return;
    }
    setError('');
    setLoading(true);
    try {
      const res = await authClient.signIn.magicLink({ email, callbackURL: redirectTo });
      if (res.error) {
        setError(res.error.message || 'Failed to send magic link');
      } else {
        setMagicLinkSent(true);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="rounded-3xl border border-white/10 bg-[#0b1329]/90 p-6 sm:p-8 space-y-5 shadow-2xl">
      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-200">
          {error}
        </div>
      )}
      {magicLinkSent && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
          Check your email for your sign-in magic link.
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        {mode === 'signup' && (
          <label className="block space-y-1.5">
            <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Display Name</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Collector name"
              className="w-full rounded-xl border border-white/10 bg-black/40 px-4 py-2.5 text-sm text-white focus:border-orange-500 focus:outline-none"
            />
          </label>
        )}
        <label className="block space-y-1.5">
          <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Email</span>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className="w-full rounded-xl border border-white/10 bg-black/40 px-4 py-2.5 text-sm text-white focus:border-orange-500 focus:outline-none"
          />
        </label>
        <label className="block space-y-1.5">
          <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Password</span>
          <input
            type="password"
            required
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Minimum 6 characters"
            className="w-full rounded-xl border border-white/10 bg-black/40 px-4 py-2.5 text-sm text-white focus:border-orange-500 focus:outline-none"
          />
        </label>
        <button
          type="submit"
          disabled={loading}
          className="w-full rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 py-3 text-sm font-bold text-white hover:from-orange-400 hover:to-amber-400 disabled:opacity-50"
        >
          {loading ? 'Working...' : mode === 'signup' ? 'Create Account' : 'Sign In'}
        </button>
      </form>

      {mode === 'login' && (
        <button
          type="button"
          disabled={loading}
          onClick={handleMagicLink}
          className="w-full rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 py-2.5 text-xs font-bold text-zinc-200 disabled:opacity-50"
        >
          Email Me a Magic Link
        </button>
      )}

      <p className="text-center text-xs text-zinc-400">
        {mode === 'login' ? (
          <>
            New to TCGMaster?{' '}
            <a href={`/signup?redirectTo=${encodeURIComponent(redirectTo)}`} className="text-orange-400 font-semibold hover:underline">
              Create an account
            </a>
          </>
        ) : (
          <>
            Already have an account?{' '}
            <a href={`/login?redirectTo=${encodeURIComponent(redirectTo)}`} className="text-orange-400 font-semibold hover:underline">
              Sign in
            </a>
          </>
        )}
      </p>
    </div>
  );
}
