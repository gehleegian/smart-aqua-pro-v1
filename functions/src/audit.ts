import { createHash } from 'node:crypto';
import type { DocumentReference, Firestore, Transaction, WriteBatch } from 'firebase-admin/firestore';

/**
 * Task 1C activity log (audit_logs). Server-written only (firestore.rules
 * denies every client write). Every entry carries the new fields plus the
 * old ones (`actor`, `action`, `target`, `orgId`, `details`, `at`) so older
 * readers and older docs keep working.
 */
export type AuditStatus = 'success' | 'failed';
export type AuditRole = 'platform_admin' | 'owner' | 'caretaker' | 'user' | 'device' | 'system';
export type AuditModule =
  | 'auth'
  | 'accounts'
  | 'team'
  | 'device'
  | 'command'
  | 'aquarium'
  | 'maintenance'
  | 'rules'
  | 'organization';

export type AuditInput = {
  actorUid: string | null;
  actorName?: string | null;
  actorRole?: AuditRole | null;
  action: string;
  module: AuditModule;
  description: string;
  status?: AuditStatus;
  target: string;
  orgId: string | null;
  details?: Record<string, unknown>;
  at: number;
};

export function auditDoc(input: AuditInput) {
  return {
    // Old fields (kept so old readers still render).
    actor: input.actorUid ?? 'system',
    action: input.action,
    target: input.target,
    orgId: input.orgId,
    details: input.details ?? {},
    at: input.at,
    // Task 1C fields.
    actorUid: input.actorUid,
    actorName: input.actorName ?? null,
    actorRole: input.actorRole ?? (input.actorUid ? 'user' : 'system'),
    module: input.module,
    description: input.description.slice(0, 300),
    status: input.status ?? 'success',
  };
}

type Writer = Transaction | WriteBatch;

/** Writes one audit entry in the transaction or batch and returns its ref. */
export function writeAudit(writer: Writer, firestore: Firestore, input: AuditInput, ref?: DocumentReference): DocumentReference {
  const target = ref ?? firestore.collection('audit_logs').doc();
  const data = auditDoc(input);
  (writer as Transaction).create(target, data);
  return target;
}

/** Same as writeAudit with no transaction, but awaited. */
export async function addAudit(firestore: Firestore, input: AuditInput, ref?: DocumentReference) {
  const target = ref ?? firestore.collection('audit_logs').doc();
  await target.create(auditDoc(input));
  return target;
}

/** Display name and role of a user for the log (role inside orgId when given). */
export async function actorProfile(firestore: Firestore, uid: string | null, orgId?: string | null): Promise<{ name: string | null; role: AuditRole }> {
  if (!uid) return { name: null, role: 'system' };
  const [profile, member] = await Promise.all([
    firestore.doc(`users/${uid}`).get(),
    orgId ? firestore.doc(`organizations/${orgId}/members/${uid}`).get() : Promise.resolve(null),
  ]);
  const name = (profile.get('name') as string | undefined) || (profile.get('full_name') as string | undefined) || (profile.get('email') as string | undefined) || null;
  if (profile.get('role') === 'Admin') return { name, role: 'platform_admin' };
  const memberRole = member?.exists ? member.get('role') : null;
  return { name, role: memberRole === 'owner' || memberRole === 'caretaker' ? memberRole : 'user' };
}

export async function orgOwnerUids(firestore: Firestore, orgId: string | null) {
  if (!orgId) return [];
  const owners = await firestore.collection(`organizations/${orgId}/members`).where('role', '==', 'owner').get();
  return owners.docs.map((doc) => doc.id);
}

/** Every org the user belongs to (owner or caretaker). */
export async function memberOrgIds(firestore: Firestore, uid: string) {
  const snapshot = await firestore.collectionGroup('members').where('uid', '==', uid).get();
  return snapshot.docs
    .filter((doc) => doc.get('role') === 'owner' || doc.get('role') === 'caretaker')
    .map((doc) => ({ orgId: doc.ref.parent.parent?.id ?? '', role: doc.get('role') as 'owner' | 'caretaker' }))
    .filter((entry) => entry.orgId);
}

/**
 * Server-only rate limit (collection `audit_rate_limits`, default deny in
 * firestore.rules). Returns false when over `max` per `windowMs`.
 */
export async function takeAuditRateLimit(firestore: Firestore, key: string, now: number, max = 20, windowMs = 60 * 60_000) {
  const ref = firestore.doc(`audit_rate_limits/${createHash('sha256').update(key).digest('hex')}`);
  return firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const windowStart = Number(snapshot.get('windowStart') ?? 0);
    const count = Number(snapshot.get('count') ?? 0);
    const inWindow = now - windowStart < windowMs;
    if (inWindow && count >= max) return false;
    transaction.set(ref, { windowStart: inWindow ? windowStart : now, count: inWindow ? count + 1 : 1, expiresAt: now + windowMs });
    return true;
  });
}
