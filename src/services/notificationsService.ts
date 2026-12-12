import {
  collection, doc, getDocs, limit, onSnapshot, orderBy, query, updateDoc, where, writeBatch,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { auth, db, functions } from '../firebase';

/**
 * Task 1C per-user inbox (notifications/{id}). Server-written only; the
 * recipient may change only read/readAt (firestore.rules). Live via onSnapshot.
 */
export type InboxType = 'alert' | 'reminder' | 'activity' | 'team' | 'device' | 'security' | 'report';
export type InboxNotification = {
  id: string;
  recipientUid: string;
  orgId: string | null;
  type: InboxType;
  title: string;
  body: string;
  severity: 'info' | 'warning' | 'critical';
  link: { page: string; aquariumId?: string };
  sourceAlertId: string | null;
  sourceAuditId: string | null;
  read: boolean;
  readAt: number | null;
  createdAt: number;
};

const TYPES = new Set<InboxType>(['alert', 'reminder', 'activity', 'team', 'device', 'security', 'report']);

export function mapNotification(id: string, data: Record<string, unknown>): InboxNotification {
  const link = (data.link ?? {}) as Record<string, unknown>;
  return {
    id,
    recipientUid: String(data.recipientUid ?? ''),
    orgId: typeof data.orgId === 'string' ? data.orgId : null,
    type: TYPES.has(data.type as InboxType) ? (data.type as InboxType) : 'activity',
    title: String(data.title ?? ''),
    body: String(data.body ?? ''),
    severity: data.severity === 'critical' || data.severity === 'warning' ? data.severity : 'info',
    link: {
      page: typeof link.page === 'string' ? link.page : 'dashboard',
      ...(typeof link.aquariumId === 'string' ? { aquariumId: link.aquariumId } : {}),
    },
    sourceAlertId: typeof data.sourceAlertId === 'string' ? data.sourceAlertId : null,
    sourceAuditId: typeof data.sourceAuditId === 'string' ? data.sourceAuditId : null,
    read: data.read === true,
    readAt: typeof data.readAt === 'number' ? data.readAt : null,
    createdAt: typeof data.createdAt === 'number' ? data.createdAt : 0,
  };
}

/** Newest first, live. */
export function subscribeToNotifications(
  uid: string,
  max: number,
  onChange: (items: InboxNotification[]) => void,
  onError?: (error: Error) => void
) {
  return onSnapshot(
    query(collection(db, 'notifications'), where('recipientUid', '==', uid), orderBy('createdAt', 'desc'), limit(max)),
    (snapshot) => onChange(snapshot.docs.map((entry) => mapNotification(entry.id, entry.data()))),
    (error) => onError?.(error)
  );
}

/** Live unread count (capped at `cap`, shown as "cap+"). */
export function subscribeToUnreadCount(uid: string, onChange: (count: number) => void, cap = 99) {
  return onSnapshot(
    query(collection(db, 'notifications'), where('recipientUid', '==', uid), where('read', '==', false), limit(cap + 1)),
    (snapshot) => onChange(snapshot.size),
    (error) => console.warn('Unread count unavailable.', error)
  );
}

export async function setNotificationRead(id: string, read: boolean) {
  await updateDoc(doc(db, 'notifications', id), { read, readAt: read ? Date.now() : null });
}

export async function markAllNotificationsRead(uid: string) {
  // Batches of up to 400 until no unread remain.
  for (;;) {
    const snapshot = await getDocs(query(collection(db, 'notifications'), where('recipientUid', '==', uid), where('read', '==', false), limit(400)));
    if (snapshot.empty) return;
    const batch = writeBatch(db);
    const now = Date.now();
    snapshot.docs.forEach((entry) => batch.update(entry.ref, { read: true, readAt: now }));
    await batch.commit();
    if (snapshot.size < 400) return;
  }
}

// ---------------------------------------------------------------------------
// recordAuthEvent (Task 1C). Best effort: a failed log never blocks sign-in.
// ---------------------------------------------------------------------------
export type AuthEventInput =
  | { type: 'login' | 'logout' | 'password_changed' }
  | { type: 'email_verified' | 'password_reset_completed'; t: string; oobCode: string };

export async function recordAuthEvent(input: AuthEventInput) {
  try {
    if ((input.type === 'login' || input.type === 'logout' || input.type === 'password_changed') && !auth.currentUser) return;
    await httpsCallable(functions, 'recordAuthEvent')(input);
  } catch (error) {
    console.warn('Could not record the auth event.', error);
  }
}
