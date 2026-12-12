import { createHash } from 'node:crypto';
import type { Auth } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import { actorProfile, auditDoc, memberOrgIds, takeAuditRateLimit, type AuditInput } from './audit.js';
import { hashOobCode } from './email/authEmails.js';
import { safeNotify, type NotificationSender } from './notifications.js';

/**
 * Task 1C recordAuthEvent callable (web + mobile).
 *
 * Signed in:   { type: 'login' | 'logout' | 'password_changed' }        uid from auth
 * Link holder: { type: 'email_verified' | 'password_reset_completed', t, oobCode }
 *   No auth needed (the user is often signed out on /auth/action). The event is
 *   accepted only for an email_deliveries record whose oobCode hash matches,
 *   whose mode matches, and which markActionLinkUsed already marked used; each
 *   delivery is logged once (auditedAt).
 *
 * Returns { recorded: true, auditIds } or { recorded: false, reason }.
 * The event is written to the audit log of each org the user belongs to (so
 * owners see their team's sign-ins), or once with orgId null when none.
 */
export type AuthEventType = 'login' | 'logout' | 'email_verified' | 'password_reset_completed' | 'password_changed';
const SIGNED_IN_TYPES = new Set<AuthEventType>(['login', 'logout', 'password_changed']);
const LINK_TYPES = new Set<AuthEventType>(['email_verified', 'password_reset_completed']);
const DELIVERY_ID = /^[A-Za-z0-9]{10,40}$/;
const OOB_CODE = /^[A-Za-z0-9_-]{10,512}$/;
const MAX_ORG_COPIES = 10;

const DESCRIPTIONS: Record<AuthEventType, string> = {
  login: 'Signed in',
  logout: 'Signed out',
  email_verified: 'Verified their email address',
  password_reset_completed: 'Reset their password using an emailed link',
  password_changed: 'Changed their password',
};

export class AuthEventError extends Error {
  constructor(readonly code: 'unauthenticated' | 'invalid-argument' | 'resource-exhausted' | 'permission-denied', message: string) {
    super(message);
    this.name = 'AuthEventError';
  }
}

export type AuthEventDependencies = { firestore: Firestore; auth: Auth; sender?: NotificationSender | null; now?: () => number };
export type AuthEventCaller = { uid: string; principalType?: unknown } | null;

async function resolveLinkUid(deps: AuthEventDependencies, type: AuthEventType, data: Record<string, unknown>, now: number) {
  const t = typeof data.t === 'string' ? data.t : '';
  const oobCode = typeof data.oobCode === 'string' ? data.oobCode : '';
  if (!DELIVERY_ID.test(t) || !OOB_CODE.test(oobCode)) throw new AuthEventError('invalid-argument', 't and oobCode are required.');
  const ref = deps.firestore.doc(`email_deliveries/${t}`);
  const expectedMode = type === 'email_verified' ? 'verifyEmail' : 'resetPassword';
  return deps.firestore.runTransaction(async (transaction) => {
    const delivery = await transaction.get(ref);
    if (!delivery.exists || delivery.get('kind') !== 'action' || delivery.get('mode') !== expectedMode ||
      delivery.get('oobCodeHash') !== hashOobCode(oobCode)) {
      return { uid: null, reason: 'invalid' as const };
    }
    if (!delivery.get('usedAt')) return { uid: null, reason: 'link_not_used' as const };
    if (delivery.get('auditedAt')) return { uid: null, reason: 'already_recorded' as const };
    if (type === 'email_verified') {
      // Firebase must agree the address is now verified; the link stays loggable until it does.
      const user = await deps.auth.getUser(String(delivery.get('uid'))).catch(() => null);
      if (!user?.emailVerified) return { uid: null, reason: 'not_verified' as const };
    }
    transaction.update(ref, { auditedAt: now });
    return { uid: String(delivery.get('uid')), email: String(delivery.get('email') ?? ''), reason: null };
  });
}

export async function recordAuthEventCore(deps: AuthEventDependencies, caller: AuthEventCaller, data: Record<string, unknown>) {
  const type = data.type as AuthEventType;
  if (!SIGNED_IN_TYPES.has(type) && !LINK_TYPES.has(type)) throw new AuthEventError('invalid-argument', 'type is invalid.');
  if (caller?.principalType === 'device') throw new AuthEventError('permission-denied', 'Devices cannot call this operation.');
  const { firestore } = deps;
  const now = deps.now?.() ?? Date.now();

  let uid: string;
  if (SIGNED_IN_TYPES.has(type)) {
    if (!caller) throw new AuthEventError('unauthenticated', 'Authentication is required.');
    uid = caller.uid;
    if (!(await takeAuditRateLimit(firestore, `auth-event:${type}:${uid}`, now, 30))) {
      throw new AuthEventError('resource-exhausted', 'Too many events. Try again later.');
    }
  } else {
    const resolved = await resolveLinkUid(deps, type, data, now);
    if (!resolved.uid) return { recorded: false as const, reason: resolved.reason };
    uid = resolved.uid;
  }

  const memberships = (await memberOrgIds(firestore, uid)).slice(0, MAX_ORG_COPIES);
  const base = await actorProfile(firestore, uid);
  const fanoutKey = createHash('sha256').update(`${type}:${uid}:${now}`).digest('hex').slice(0, 20);
  const entries: AuditInput[] = (memberships.length ? memberships : [{ orgId: null, role: null }]).map((membership) => ({
    actorUid: uid,
    actorName: base.name,
    actorRole: base.role === 'platform_admin' ? 'platform_admin' : membership.role ?? 'user',
    action: `auth.${type}`,
    module: 'auth',
    description: DESCRIPTIONS[type],
    target: `users/${uid}`,
    orgId: membership.orgId,
    details: { fanoutKey, copies: Math.max(1, memberships.length) },
    at: now,
  }));
  const batch = firestore.batch();
  const refs = entries.map((entry) => {
    const ref = firestore.collection('audit_logs').doc();
    batch.create(ref, auditDoc(entry));
    return ref;
  });
  await batch.commit();

  if (type === 'password_reset_completed' || type === 'password_changed') {
    await safeNotify(deps, [uid], {
      orgId: entries[0].orgId,
      type: 'security',
      title: type === 'password_changed' ? 'Your password was changed' : 'Your password was reset',
      body: 'If this was not you, reset your password right away and contact your organization owner or SmartAqua support.',
      severity: 'warning',
      link: { page: 'settings' },
      sourceAuditId: refs[0].id,
      dedupeKey: `audit:${refs[0].id}`,
    });
  }
  return { recorded: true as const, auditIds: refs.map((ref) => ref.id) };
}
