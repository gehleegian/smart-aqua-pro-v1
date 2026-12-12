import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Eye, EyeOff, Loader2, XCircle } from 'lucide-react';
import { applyActionCode, confirmPasswordReset, verifyPasswordResetCode } from 'firebase/auth';
import AuthShell, { authInputClassName, authLabelClassName, authSubmitClassName } from './AuthShell';
import { auth, functions } from '../../firebase';
import { getAuthErrorCode } from '../../utils/authErrors';
import { httpsCallable } from 'firebase/functions';
import { newPasswordError, PASSWORD_RULES_HINT } from '../../utils/passwordRules';
import { recordAuthEvent } from '../../services/notificationsService';

// Task 1C: "email verified" and "password reset completed" are logged through
// recordAuthEvent with { t, oobCode }; the server checks the email_deliveries
// record (the user may be signed out here).

export const LOGIN_URL = '/?view=login';

type State =
  | { kind: 'loading' }
  | { kind: 'reset-form'; email: string }
  | { kind: 'success'; title: string; message: string }
  | { kind: 'error'; title: string; message: string };

export function actionErrorMessage(error: unknown, mode: 'verifyEmail' | 'resetPassword'): { title: string; message: string } {
  const again = mode === 'verifyEmail'
    ? 'Sign in and request a new verification email.'
    : 'Request a new password reset link from the sign-in page.';
  switch (getAuthErrorCode(error)) {
    case 'auth/expired-action-code':
      return { title: 'This link has expired', message: `For your security, links expire. ${again}` };
    case 'auth/invalid-action-code':
      return { title: 'This link is invalid or was already used', message: `Each link works only once. ${again}` };
    case 'auth/user-disabled':
      return { title: 'Account disabled', message: 'This account has been disabled. Please contact your administrator.' };
    case 'auth/user-not-found':
      return { title: 'Account not found', message: 'The account for this link no longer exists.' };
    case 'auth/weak-password':
      return { title: 'Password too weak', message: 'Choose a stronger password and try again.' };
    case 'auth/network-request-failed':
      return { title: 'Network error', message: 'Check your connection and reload this page.' };
    default:
      return { title: 'Something went wrong', message: `We could not complete this request. ${again}` };
  }
}

function readParams() {
  const params = new URLSearchParams(window.location.search);
  return { mode: params.get('mode'), oobCode: params.get('oobCode'), t: params.get('t') };
}

type LinkStatus = 'valid' | 'expired' | 'used' | 'invalid';

// SmartAqua's own expiry and single-use record (email_deliveries), checked
// before Firebase's code is touched.
async function checkLink(t: string, oobCode: string): Promise<LinkStatus> {
  const result = await httpsCallable<{ t: string; oobCode: string }, { status: LinkStatus }>(functions, 'checkActionLink')({ t, oobCode });
  return result.data.status;
}

async function markLinkUsed(t: string, oobCode: string) {
  try {
    await httpsCallable(functions, 'markActionLinkUsed')({ t, oobCode });
  } catch (error) {
    // Firebase already consumed its own one-time code, so the link cannot be reused either way.
    console.error('Could not mark the link as used:', error);
  }
}

export function linkStatusMessage(status: Exclude<LinkStatus, 'valid'>, mode: 'verifyEmail' | 'resetPassword') {
  const again = mode === 'verifyEmail'
    ? 'Sign in and request a new verification email.'
    : 'Request a new password reset link from the sign-in page.';
  const lifetime = mode === 'verifyEmail' ? '24 hours' : '1 hour';
  if (status === 'expired') return { title: 'This link has expired', message: `Links expire after ${lifetime}. ${again}` };
  if (status === 'used') return { title: 'This link was already used', message: `Each link works only once. ${again}` };
  return { title: 'This link is invalid', message: `Open the latest link from your email. ${again}` };
}

export default function AuthAction() {
  const [{ mode, oobCode, t }] = useState(readParams);
  const validLink = Boolean(oobCode) && Boolean(t) && (mode === 'verifyEmail' || mode === 'resetPassword');
  const [state, setState] = useState<State>(() => validLink
    ? { kind: 'loading' }
    : { kind: 'error', title: 'This link is invalid', message: 'The link is incomplete or not supported. Open the link from your email again.' });
  const started = useRef(false);

  useEffect(() => {
    // applyActionCode consumes the code, so it must run once (React strict mode runs effects twice).
    if (started.current || !validLink || !oobCode || !t) return;
    started.current = true;
    const actionMode = mode as 'verifyEmail' | 'resetPassword';
    (async () => {
      let status: LinkStatus;
      try {
        status = await checkLink(t, oobCode);
      } catch {
        setState({ kind: 'error', title: 'Something went wrong', message: 'We could not check this link. Check your connection and reload this page.' });
        return;
      }
      if (status !== 'valid') {
        setState({ kind: 'error', ...linkStatusMessage(status, actionMode) });
        return;
      }
      try {
        if (actionMode === 'verifyEmail') {
          await applyActionCode(auth, oobCode);
          await markLinkUsed(t, oobCode);
          await recordAuthEvent({ type: 'email_verified', t, oobCode });
          setState({ kind: 'success', title: 'Email verified', message: 'Your email address is verified. You can now sign in to SmartAqua Pro.' });
        } else {
          setState({ kind: 'reset-form', email: await verifyPasswordResetCode(auth, oobCode) });
        }
      } catch (error) {
        setState({ kind: 'error', ...actionErrorMessage(error, actionMode) });
      }
    })();
  }, [mode, oobCode, t, validLink]);

  return (
    <AuthShell onBack={() => window.location.assign(LOGIN_URL)}>
      {state.kind === 'loading' && (
        <div className="flex items-center justify-center gap-3 py-6 text-slate-300" role="status">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
          Checking your link…
        </div>
      )}
      {state.kind === 'reset-form' && oobCode && t && (
        <ResetPasswordForm
          email={state.email}
          oobCode={oobCode}
          deliveryId={t}
          onDone={(next) => setState(next)}
        />
      )}
      {(state.kind === 'success' || state.kind === 'error') && (
        <ResultMessage success={state.kind === 'success'} title={state.title} message={state.message} />
      )}
    </AuthShell>
  );
}

function ResultMessage({ success, title, message }: { success: boolean; title: string; message: string }) {
  const Icon = success ? CheckCircle2 : XCircle;
  return (
    <div className="text-center" role={success ? 'status' : 'alert'}>
      <Icon className={`mx-auto mb-4 h-12 w-12 ${success ? 'text-teal-300' : 'text-red-400'}`} aria-hidden="true" />
      <h1 className="mb-2 text-xl font-bold text-white">{title}</h1>
      <p className="mb-6 text-sm text-slate-300">{message}</p>
      <a href={LOGIN_URL} className={authSubmitClassName}>Back to sign in</a>
    </div>
  );
}

function ResetPasswordForm({ email, oobCode, deliveryId, onDone }: { email: string; oobCode: string; deliveryId: string; onDone: (state: State) => void }) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const problem = newPasswordError(password, confirmPassword);
    if (problem) {
      setError(problem);
      return;
    }
    try {
      setSaving(true);
      setError('');
      // The form may have been open past the 1-hour limit, so check again.
      const status = await checkLink(deliveryId, oobCode);
      if (status !== 'valid') {
        onDone({ kind: 'error', ...linkStatusMessage(status, 'resetPassword') });
        return;
      }
      await confirmPasswordReset(auth, oobCode, password);
      await markLinkUsed(deliveryId, oobCode);
      await recordAuthEvent({ type: 'password_reset_completed', t: deliveryId, oobCode });
      onDone({ kind: 'success', title: 'Password updated', message: 'Your password has been changed. Sign in with your new password.' });
    } catch (err) {
      const code = getAuthErrorCode(err);
      if (code === 'auth/weak-password' || code === 'auth/network-request-failed') {
        setError(actionErrorMessage(err, 'resetPassword').message);
      } else {
        onDone({ kind: 'error', ...actionErrorMessage(err, 'resetPassword') });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate>
      <h1 className="mb-1 text-xl font-bold text-white">Choose a new password</h1>
      <p className="mb-6 text-sm text-slate-400">For <span className="text-slate-200">{email}</span></p>
      {error && (
        <p className="mb-4 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-300" role="alert">{error}</p>
      )}
      <label htmlFor="reset-password" className={authLabelClassName}>New password</label>
      <div className="relative mb-4">
        <input
          id="reset-password"
          type={showPassword ? 'text' : 'password'}
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Create a new password"
          aria-describedby="reset-password-hint"
          className={`${authInputClassName} pr-12`}
        />
        <button
          type="button"
          onClick={() => setShowPassword(!showPassword)}
          aria-label={showPassword ? 'Hide password' : 'Show password'}
          aria-pressed={showPassword}
          className="absolute right-3 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-200"
        >
          {showPassword ? <EyeOff className="h-5 w-5" aria-hidden="true" /> : <Eye className="h-5 w-5" aria-hidden="true" />}
        </button>
      </div>
      <p id="reset-password-hint" className="-mt-2 mb-4 text-xs text-slate-400">{PASSWORD_RULES_HINT}</p>
      <label htmlFor="reset-password-confirm" className={authLabelClassName}>Confirm new password</label>
      <input
        id="reset-password-confirm"
        type={showPassword ? 'text' : 'password'}
        autoComplete="new-password"
        value={confirmPassword}
        onChange={(e) => setConfirmPassword(e.target.value)}
        placeholder="Repeat the new password"
        className={`${authInputClassName} mb-6`}
      />
      <button type="submit" disabled={saving} className={authSubmitClassName}>
        {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        {saving ? 'Saving…' : 'Update password'}
      </button>
    </form>
  );
}
