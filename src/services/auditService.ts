import {
  collection, getDocs, limit, orderBy, query, startAfter, where,
  type QueryConstraint, type QueryDocumentSnapshot, type Timestamp,
} from 'firebase/firestore';
import { db } from '../firebase';

// FR22 / Task 1C activity logs. audit_logs: written only by Cloud Functions
// (claims, team, maintenance, commands, auth events, settings, rules).
// security_audit_events: the trusted mutations (roles, revocation, transfers);
// platform admin only. Old audit_logs docs have only actor/action/target/
// orgId/details/at; module, description, role and status are derived for them.
export type AuditStatus = 'success' | 'failed';
export type AuditEntry = {
  id: string;
  source: 'org' | 'security';
  actor: string;
  actorName: string | null;
  actorRole: string;
  action: string;
  module: string;
  description: string;
  status: AuditStatus;
  target: string;
  orgId: string | null;
  details: Record<string, unknown>;
  at: number;
};

export const AUDIT_PAGE_FETCH = 500;

function toMillis(value: unknown) {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object' && 'toMillis' in value) return (value as Timestamp).toMillis();
  return 0;
}

const MODULE_BY_PREFIX: Array<[string, string]> = [
  ['device.', 'device'], ['invite.', 'team'], ['member.', 'team'], ['maintenance.', 'maintenance'],
  ['org.', 'organization'], ['rule.', 'rules'], ['species.', 'rules'], ['auth.', 'auth'], ['account.', 'accounts'],
  ['command.', 'command'], ['aquarium.', 'aquarium'],
];

export function legacyModule(action: string) {
  return MODULE_BY_PREFIX.find(([prefix]) => action.startsWith(prefix))?.[1] ?? 'other';
}

export function mapAuditDoc(id: string, data: Record<string, unknown>): AuditEntry {
  const action = String(data.action ?? '');
  const actor = String(data.actorUid ?? data.actor ?? '');
  return {
    id,
    source: 'org',
    actor: actor === 'system' ? '' : actor,
    actorName: typeof data.actorName === 'string' ? data.actorName : null,
    actorRole: typeof data.actorRole === 'string' ? data.actorRole : (action.startsWith('org.') || action.startsWith('rule.') || action.startsWith('species.') ? 'platform_admin' : ''),
    action,
    module: typeof data.module === 'string' ? data.module : legacyModule(action),
    description: typeof data.description === 'string' && data.description ? data.description : auditActionLabel(action),
    status: data.status === 'failed' ? 'failed' : 'success',
    target: String(data.target ?? ''),
    orgId: typeof data.orgId === 'string' ? data.orgId : null,
    details: (data.details as Record<string, unknown>) ?? {},
    at: toMillis(data.at),
  };
}

function mapSecurityDoc(id: string, data: Record<string, unknown>): AuditEntry {
  const action = `${String(data.type ?? 'security')}.${String(data.stage ?? '')}`;
  return {
    id, source: 'security', actor: String(data.actorUid ?? ''), actorName: null, actorRole: '',
    action, module: 'security', description: auditActionLabel(action),
    status: /fail|recovery|denied/i.test(String(data.stage ?? '')) ? 'failed' : 'success',
    target: String(data.resourceId ?? ''), orgId: null,
    details: Object.fromEntries(Object.entries(data).filter(([key]) => !['actorUid', 'type', 'stage', 'resourceId', 'recordedAt'].includes(key))),
    at: toMillis(data.recordedAt),
  };
}

export type AuditRange = { from?: number | null; to?: number | null };
export type AuditPage = { entries: AuditEntry[]; cursor: QueryDocumentSnapshot | null; hasMore: boolean };

/**
 * One server page of audit_logs, newest first, within the date range.
 * orgId given: that org (owner). null: every entry (platform admin).
 */
export async function fetchAuditPage(orgId: string | null, range: AuditRange, cursor: QueryDocumentSnapshot | null): Promise<AuditPage> {
  const constraints: QueryConstraint[] = [];
  if (orgId) constraints.push(where('orgId', '==', orgId));
  if (range.from) constraints.push(where('at', '>=', range.from));
  if (range.to) constraints.push(where('at', '<=', range.to));
  constraints.push(orderBy('at', 'desc'));
  if (cursor) constraints.push(startAfter(cursor));
  constraints.push(limit(AUDIT_PAGE_FETCH));
  const snapshot = await getDocs(query(collection(db, 'audit_logs'), ...constraints));
  return {
    entries: snapshot.docs.map((entry) => mapAuditDoc(entry.id, entry.data())),
    cursor: snapshot.docs.at(-1) ?? null,
    hasMore: snapshot.size === AUDIT_PAGE_FETCH,
  };
}

/** Platform admin: the trusted-mutation security events in the range (newest 300). */
export async function fetchSecurityEvents(range: AuditRange): Promise<AuditEntry[]> {
  const constraints: QueryConstraint[] = [];
  if (range.from) constraints.push(where('recordedAt', '>=', new Date(range.from)));
  if (range.to) constraints.push(where('recordedAt', '<=', new Date(range.to)));
  const snapshot = await getDocs(query(collection(db, 'security_audit_events'), ...constraints, orderBy('recordedAt', 'desc'), limit(300)));
  return snapshot.docs.map((entry) => mapSecurityDoc(entry.id, entry.data()));
}

/** Auth events are copied into each of the user's orgs; the admin sees one. */
export function dedupeFanout(entries: AuditEntry[]) {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    const key = typeof entry.details.fanoutKey === 'string' ? entry.details.fanoutKey : null;
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export type AuditFilters = {
  text: string;
  role: string;
  module: string;
  action: string;
  status: string;
};

/** Pure: text search over actor, action and description; exact match for the rest. */
export function filterAudit(entries: AuditEntry[], filters: AuditFilters, nameOf: (entry: AuditEntry) => string) {
  const text = filters.text.trim().toLowerCase();
  return entries.filter((entry) =>
    (filters.role === 'all' || entry.actorRole === filters.role)
    && (filters.module === 'all' || entry.module === filters.module)
    && (filters.action === 'all' || entry.action === filters.action)
    && (filters.status === 'all' || entry.status === filters.status)
    && (!text || [nameOf(entry), entry.action, auditActionLabel(entry.action), entry.description].some((value) => value.toLowerCase().includes(text))));
}

const ACTION_LABELS: Record<string, string> = {
  'device.claim': 'Claimed a device',
  'device.remove': 'Removed a device',
  'device.hardware.confirm': 'Confirmed installed device hardware',
  'invite.create': 'Created an invite',
  'invite.accept': 'Accepted an invite',
  'invite.revoke': 'Revoked an invite',
  'member.remove': 'Removed a member',
  'member.assignments': 'Changed tank assignments',
  'member.promote': 'Made a member owner',
  'member.demote': 'Made an owner caretaker',
  'maintenance.log': 'Logged maintenance',
  'org.suspend': 'Suspended the organization',
  'org.reactivate': 'Reactivated the organization',
  'org.migrate': 'Migrated to organizations',
  'rule.create': 'Created a rule',
  'rule.update': 'Edited a rule',
  'rule.approve': 'Approved a rule',
  'species.create': 'Created species defaults',
  'species.update': 'Edited species defaults',
  'species.approve': 'Approved species defaults',
  'auth.verification_email.sent': 'Was sent a verification email',
  'auth.password_reset.requested': 'Requested a password reset',
  'auth.login': 'Signed in',
  'auth.logout': 'Signed out',
  'auth.email_verified': 'Verified email',
  'auth.password_reset_completed': 'Completed a password reset',
  'auth.password_changed': 'Changed password',
  'command.sent': 'Sent a device command',
  'command.acked': 'Device acknowledged a command',
  'command.failed': 'Device command failed',
  'command.no_response': 'Device did not acknowledge a command',
  'aquarium.thresholds.update': 'Changed thresholds',
  'aquarium.automation.update': 'Changed automation settings',
  'account.create': 'Created an account',
  'account.password_changed': 'Changed a temporary password',
  'account.resend_password': 'Resent a temporary password',
  'account.expired': 'Disabled an expired account',
};

export function auditActionLabel(action: string) {
  return ACTION_LABELS[action] ?? action;
}

export const ROLE_LABELS: Record<string, string> = {
  platform_admin: 'Platform Admin',
  owner: 'Owner',
  caretaker: 'Caretaker',
  user: 'User',
  device: 'Device',
  system: 'System',
};
