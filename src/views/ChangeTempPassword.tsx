import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import AuthShell, { authInputClassName, authLabelClassName, authSubmitClassName } from '../components/auth/AuthShell';
import { changeTempPassword } from '../services/authService';
import { newPasswordError, PASSWORD_RULES_HINT } from '../utils/passwordRules';

/** Task 1B: the only screen an account on a temporary password can reach. */
export default function ChangeTempPassword({ onChanged, onSignOut }: { onChanged: (password: string) => Promise<void>; onSignOut: () => void }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const invalid = newPasswordError(password, confirm);
    if (invalid) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await changeTempPassword(password);
      await onChanged(password);
    } catch (err) {
      setError(err instanceof Error && err.message !== 'internal' ? err.message : 'The password could not be changed. Try again.');
      setBusy(false);
    }
  };

  return (
    <AuthShell onBack={onSignOut}>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-white">Change your password</h1>
        <p className="mt-1 text-sm text-slate-300">Replace your temporary password before using SmartAqua Pro.</p>
      </div>
      {error && <div role="alert" className="mb-5 rounded-lg border border-rose-400/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">{error}</div>}
      <form noValidate onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <div className="mb-4">
          <label htmlFor="new-password" className={authLabelClassName}>New password</label>
          <input id="new-password" type={show ? 'text' : 'password'} autoComplete="new-password" value={password}
            onChange={(event) => setPassword(event.target.value)} aria-describedby="new-password-hint" className={authInputClassName} />
          <p id="new-password-hint" className="mt-2 text-xs text-slate-400">{PASSWORD_RULES_HINT}</p>
        </div>
        <div className="mb-4">
          <label htmlFor="confirm-password" className={authLabelClassName}>Confirm new password</label>
          <input id="confirm-password" type={show ? 'text' : 'password'} autoComplete="new-password" value={confirm}
            onChange={(event) => setConfirm(event.target.value)} className={authInputClassName} />
        </div>
        <label className="mb-6 flex items-center gap-2 text-sm text-slate-300">
          <input type="checkbox" className="accent-teal-500" checked={show} onChange={(event) => setShow(event.target.checked)} /> Show passwords
        </label>
        <button type="submit" disabled={busy} className={authSubmitClassName}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {busy ? 'Saving…' : 'Change password'}
        </button>
      </form>
    </AuthShell>
  );
}
