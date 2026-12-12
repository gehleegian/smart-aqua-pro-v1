// Branded verification and password-reset emails (Task 1A).
// Firebase Admin generates the one-time action codes; we only lift `mode` and
// `oobCode` out of Firebase's link and point them at the web app's own
// /auth/action page, then send the email through Brevo.
import { createHash } from 'node:crypto';
import type { Auth } from 'firebase-admin/auth';
import type { DocumentSnapshot, Firestore } from 'firebase-admin/firestore';
import { APP_BASE_URL, renderEmail, type RenderedEmail } from './layout.js';
import { isEmailAddress } from './sendEmail.js';
import { addAudit } from '../audit.js';

export type AuthEmailDependencies = {
  auth: Auth;
  firestore: Firestore;
  send: (to: string, subject: string, html: string, text: string) => Promise<unknown>;
  appBaseUrl?: string;
  now?: () => number;
};

export class AuthEmailError extends Error {
  readonly code: 'unauthenticated' | 'failed-precondition' | 'invalid-argument' | 'resource-exhausted' | 'unavailable';
  constructor(code: AuthEmailError['code'], message: string) {
    super(message);
    this.name = 'AuthEmailError';
    this.code = code;
  }
}

export type ActionMode = 'verifyEmail' | 'resetPassword';

// Short, server-only windows. The docs live in `email_rate_limits`, which no
// client can read or write (firestore.rules default deny).
export const RATE_LIMIT = { minIntervalMs: 60_000, windowMs: 60 * 60_000, maxPerWindow: 5 } as const;

// Our own lifetimes, enforced by checkActionLink on top of Firebase's oobCode
// (Firebase's docs call the code one-time but do not publish its lifetime).
export const ACTION_LINK_TTL_MS: Record<ActionMode, number> = {
  resetPassword: 60 * 60_000,
  verifyEmail: 24 * 60 * 60_000,
};
export const RESET_EXPIRY_NOTE = 'This link expires in 1 hour and can be used only once. If it has expired, request a new one from the sign-in page.';
export const VERIFY_EXPIRY_NOTE = 'This link expires in 24 hours and can be used only once. If it has expired, sign in and request a new verification email.';

export const PASSWORD_RESET_GENERIC_RESULT = Object.freeze({
  ok: true,
  message: 'If an account exists for that email, a password reset link has been sent.',
});

export function readActionLink(firebaseLink: string, expectedMode: ActionMode): { mode: ActionMode; oobCode: string } {
  const params = new URL(firebaseLink).searchParams;
  const mode = params.get('mode');
  const oobCode = params.get('oobCode');
  if (mode !== expectedMode || !oobCode) throw new Error('Firebase returned an unexpected action link.');
  return { mode, oobCode };
}

export function buildActionUrl(firebaseLink: string, expectedMode: ActionMode, deliveryId: string, appBaseUrl = APP_BASE_URL): string {
  const { mode, oobCode } = readActionLink(firebaseLink, expectedMode);
  const url = new URL('/auth/action', appBaseUrl);
  url.searchParams.set('mode', mode);
  url.searchParams.set('oobCode', oobCode);
  url.searchParams.set('t', deliveryId);
  return url.toString();
}

export function hashOobCode(oobCode: string) {
  return createHash('sha256').update(oobCode).digest('hex');
}

/**
 * Generates the Firebase link, records the delivery (server-only
 * `email_deliveries`) with our own expiry, and returns the app link with t=<id>.
 */
async function recordActionLink(
  deps: AuthEmailDependencies,
  firebaseLink: string,
  mode: ActionMode,
  user: { uid: string; email: string },
  now: number
) {
  const { oobCode } = readActionLink(firebaseLink, mode);
  const ref = deps.firestore.collection('email_deliveries').doc();
  await ref.set({
    kind: 'action',
    mode,
    uid: user.uid,
    email: user.email,
    oobCodeHash: hashOobCode(oobCode),
    createdAt: now,
    expiresAt: now + ACTION_LINK_TTL_MS[mode],
    usedAt: null,
  });
  return buildActionUrl(firebaseLink, mode, ref.id, deps.appBaseUrl);
}

export type ActionLinkStatus = 'valid' | 'expired' | 'used' | 'invalid';
const DELIVERY_ID = /^[A-Za-z0-9]{10,40}$/;
const OOB_CODE = /^[A-Za-z0-9_-]{10,512}$/;

async function loadActionLink(deps: AuthEmailDependencies, data: Record<string, unknown>) {
  const t = typeof data.t === 'string' ? data.t : '';
  const oobCode = typeof data.oobCode === 'string' ? data.oobCode : '';
  if (!DELIVERY_ID.test(t) || !OOB_CODE.test(oobCode)) return null;
  const ref = deps.firestore.collection('email_deliveries').doc(t);
  const snapshot = await ref.get();
  if (!snapshot.exists || snapshot.get('kind') !== 'action' || snapshot.get('oobCodeHash') !== hashOobCode(oobCode)) return null;
  return { ref, snapshot };
}

function statusOf(snapshot: DocumentSnapshot, now: number): ActionLinkStatus {
  if (snapshot.get('usedAt')) return 'used';
  if (now >= Number(snapshot.get('expiresAt') ?? 0)) return 'expired';
  return 'valid';
}

/** No auth: the caller must hold both t and the oobCode from the email. */
export async function checkActionLinkCore(deps: AuthEmailDependencies, data: Record<string, unknown>) {
  const link = await loadActionLink(deps, data);
  if (!link) return { status: 'invalid' as const };
  const status = statusOf(link.snapshot, (deps.now ?? Date.now)());
  return status === 'valid' ? { status, mode: link.snapshot.get('mode') as ActionMode } : { status };
}

/** Called by /auth/action after Firebase accepted the code. Idempotent. */
export async function markActionLinkUsedCore(deps: AuthEmailDependencies, data: Record<string, unknown>) {
  const link = await loadActionLink(deps, data);
  if (!link) return { status: 'invalid' as const };
  const now = (deps.now ?? Date.now)();
  return deps.firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(link.ref);
    if (snapshot.get('usedAt')) return { status: 'used' as const };
    transaction.update(link.ref, { usedAt: now });
    return { status: 'marked' as const };
  });
}

export function verificationEmail(actionUrl: string): RenderedEmail & { subject: string } {
  return {
    subject: 'Verify your SmartAqua Pro email address',
    ...renderEmail({
      preheader: 'Confirm your email to finish setting up SmartAqua Pro.',
      heading: 'Verify your email address',
      paragraphs: [
        'Welcome to SmartAqua Pro. Confirm this email address to finish setting up your account and start monitoring your aquariums.',
        'Select the button below to verify your email.',
      ],
      button: { label: 'Verify email', url: actionUrl },
      expiryNote: VERIFY_EXPIRY_NOTE,
      footerNote: 'If you did not create a SmartAqua Pro account, you can ignore this email.',
    }),
  };
}

export function passwordResetEmail(actionUrl: string): RenderedEmail & { subject: string } {
  return {
    subject: 'Reset your SmartAqua Pro password',
    ...renderEmail({
      preheader: 'Use this link to choose a new SmartAqua Pro password.',
      heading: 'Reset your password',
      paragraphs: [
        'We received a request to reset the password for your SmartAqua Pro account.',
        'Select the button below to choose a new password.',
      ],
      button: { label: 'Reset password', url: actionUrl },
      expiryNote: RESET_EXPIRY_NOTE,
      footerNote: 'If you did not request a password reset, you can ignore this email. Your password will not change.',
    }),
  };
}

function rateLimitKey(kind: string, subject: string) {
  return createHash('sha256').update(`${kind}:${subject}`).digest('hex');
}

/** Records an attempt and returns false when the key is over its limit. */
export async function takeRateLimit(firestore: Firestore, kind: string, subject: string, now: number): Promise<boolean> {
  const ref = firestore.collection('email_rate_limits').doc(rateLimitKey(kind, subject));
  return firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const lastAt = Number(snapshot.get('lastAt') ?? 0);
    const windowStart = Number(snapshot.get('windowStart') ?? 0);
    const count = Number(snapshot.get('count') ?? 0);
    if (now - lastAt < RATE_LIMIT.minIntervalMs) return false;
    const inWindow = now - windowStart < RATE_LIMIT.windowMs;
    if (inWindow && count >= RATE_LIMIT.maxPerWindow) return false;
    transaction.set(ref, {
      kind,
      lastAt: now,
      windowStart: inWindow ? windowStart : now,
      count: inWindow ? count + 1 : 1,
      expiresAt: now + RATE_LIMIT.windowMs,
    });
    return true;
  });
}

function writeAudit(firestore: Firestore, action: string, uid: string, at: number, email: string) {
  return addAudit(firestore, {
    actorUid: uid,
    actorName: email,
    actorRole: 'user',
    module: 'auth',
    description: action === 'auth.password_reset.requested' ? 'Requested a password reset email' : 'Was sent a verification email',
    action,
    target: uid,
    orgId: null,
    details: { channel: 'email' },
    at,
  });
}

export type VerificationActor = { uid: string; email: string | null; emailVerified: boolean };

export async function sendVerificationEmailCore(deps: AuthEmailDependencies, actor: VerificationActor) {
  const now = (deps.now ?? Date.now)();
  // The token can be stale right after verifying, so ask Auth directly.
  const user = await deps.auth.getUser(actor.uid);
  if (user.emailVerified) return { status: 'already-verified' as const };
  const email = user.email ?? actor.email;
  if (!isEmailAddress(email)) throw new AuthEmailError('failed-precondition', 'This account has no email address.');
  if (!(await takeRateLimit(deps.firestore, 'verify', actor.uid, now))) {
    throw new AuthEmailError('resource-exhausted', 'A verification email was sent recently. Wait a minute and try again.');
  }
  const actionUrl = await recordActionLink(deps, await deps.auth.generateEmailVerificationLink(email), 'verifyEmail', { uid: actor.uid, email }, now);
  const message = verificationEmail(actionUrl);
  try {
    await deps.send(email, message.subject, message.html, message.text);
  } catch {
    throw new AuthEmailError('unavailable', 'The verification email could not be sent. Try again later.');
  }
  await writeAudit(deps.firestore, 'auth.verification_email.sent', actor.uid, now, email);
  return { status: 'sent' as const };
}

/**
 * Always resolves to the same generic result, whether or not the account
 * exists, was rate limited, or the send failed, so the response never reveals
 * which emails have accounts. `onInternalError` lets the caller log failures.
 */
export async function requestPasswordResetCore(
  deps: AuthEmailDependencies,
  data: Record<string, unknown>,
  onInternalError: (error: unknown) => void = () => {}
) {
  const raw = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
  if (!isEmailAddress(raw)) throw new AuthEmailError('invalid-argument', 'Enter a valid email address.');
  const now = (deps.now ?? Date.now)();
  try {
    if (!(await takeRateLimit(deps.firestore, 'reset', raw, now))) return PASSWORD_RESET_GENERIC_RESULT;
    let user;
    try {
      user = await deps.auth.getUserByEmail(raw);
    } catch (error) {
      if ((error as { code?: string }).code === 'auth/user-not-found') return PASSWORD_RESET_GENERIC_RESULT;
      throw error;
    }
    if (user.disabled || !user.email) return PASSWORD_RESET_GENERIC_RESULT;
    const actionUrl = await recordActionLink(deps, await deps.auth.generatePasswordResetLink(user.email), 'resetPassword', { uid: user.uid, email: user.email }, now);
    const message = passwordResetEmail(actionUrl);
    await deps.send(user.email, message.subject, message.html, message.text);
    await writeAudit(deps.firestore, 'auth.password_reset.requested', user.uid, now, user.email);
  } catch (error) {
    onInternalError(error);
  }
  return PASSWORD_RESET_GENERIC_RESULT;
}
