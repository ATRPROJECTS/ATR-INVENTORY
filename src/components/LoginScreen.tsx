import { useState } from 'react';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { Eye, EyeOff } from 'lucide-react';
import type { StaffAccount, UserProfile } from '../types';
import { auth, db, ensureGatewaySession, extractFriendlyError } from '../lib/firebase';
import { verifyPassword } from '../lib/passwordHash';
import { normalizeUsername, usernameToEmail } from '../lib/utils';

interface LoginScreenProps {
  ownerProfile?: UserProfile | null;
  accessError?: string | null;
  signedInUid?: string | null;
  signedInEmail?: string | null;
  onLoginSuccess: (sessionKey: string) => void;
  onDisconnectOwner?: () => void;
}

export function LoginScreen({
  ownerProfile,
  onLoginSuccess,
}: LoginScreenProps) {
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = normalizeUsername(userId);
    if (!cleaned || cleaned.length < 2) {
      setError('Enter a valid User ID.');
      return;
    }
    if (!password) {
      setError('Enter your password.');
      return;
    }

    setError(null);
    setLoading(true);

    try {
      // 1. Ensure Firebase client has active gateway/auth connection
      await ensureGatewaySession();

      // 2. Check if logging in as Owner
      if (cleaned === 'owner' || (ownerProfile && cleaned === ownerProfile.username.toLowerCase())) {
        try {
          const ownerEmail = ownerProfile?.email || usernameToEmail('owner');
          await signInWithEmailAndPassword(auth, ownerEmail, password);
          setPassword('');
          onLoginSuccess('OWNER');
          return;
        } catch (authErr) {
          // If direct Owner auth fails, check if a staff account exists with this User ID before failing
          const staffCheck = await getDoc(doc(db, 'staff', cleaned));
          if (!staffCheck.exists()) {
            throw authErr;
          }
        }
      }

      // 3. Authenticate staff account from Firestore /staff/{username}
      const staffSnap = await getDoc(doc(db, 'staff', cleaned));
      if (!staffSnap.exists()) {
        setError('Invalid User ID or password.');
        return;
      }

      const staffData = staffSnap.data() as Omit<StaffAccount, 'id'>;
      if (!staffData.active) {
        setError('This account has been deactivated. Please contact Admin.');
        return;
      }

      const ok = await verifyPassword(password, staffData.passwordHash);
      if (!ok) {
        setError('Invalid User ID or password.');
        return;
      }

      setPassword('');
      onLoginSuccess(staffSnap.id);
    } catch (err) {
      setError(extractFriendlyError(err, 'Invalid User ID or password.'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-950 px-4 py-8">
      <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-2xl text-white">
        <div className="flex items-center gap-2 mb-2">
          <span className="bg-amber-500 text-slate-950 px-2 py-0.5 rounded text-xs font-black uppercase tracking-wide">
            Pro
          </span>
          <h1 className="text-xl font-bold tracking-tight">
            ATR Billings Login
          </h1>
        </div>
        <p className="text-xs text-slate-400 mb-5 leading-relaxed">
          Sign in with your Owner account or Staff User ID.
        </p>

        {error && (
          <div
            role="alert"
            className="mb-4 p-3 rounded-xl bg-rose-950/70 border border-rose-800 text-xs text-rose-200"
          >
            <p className="font-medium">{error}</p>
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div>
            <label htmlFor="login-userid" className="block text-xs font-semibold text-slate-300 mb-1">
              User ID
            </label>
            <input
              id="login-userid"
              type="text"
              required
              autoCapitalize="none"
              autoComplete="username"
              placeholder="e.g. owner, damodar, alok"
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              className="w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2.5 text-sm text-white placeholder:text-slate-500 focus:ring-2 focus:ring-amber-500 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="login-password" className="block text-xs font-semibold text-slate-300 mb-1">
              Password
            </label>
            <div className="relative">
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="current-password"
                placeholder="Enter password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2.5 pr-10 text-sm text-white placeholder:text-slate-500 focus:ring-2 focus:ring-amber-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-white cursor-pointer"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 font-bold py-2.5 rounded-xl transition cursor-pointer"
          >
            {loading ? 'Verifying...' : 'Sign In'}
          </button>
        </form>

        <div className="mt-5 pt-4 border-t border-slate-800 text-[11px] text-slate-500 text-center">
          ATR Billings • Secure Multi-Role Portal (Owner, Sales, Stock Keeper)
        </div>
      </div>
    </div>
  );
}
