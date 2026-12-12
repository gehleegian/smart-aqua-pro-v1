import type { Firestore } from 'firebase-admin/firestore';
import { actorProfile, addAudit, orgOwnerUids } from './audit.js';
import { aquariumRecipients } from './aquariumAccess.js';
import { stableStringify } from './ruleEngine.js';
import { safeNotify, type NotificationSender } from './notifications.js';

/**
 * Task 1C: threshold and automation edits are direct (rules-checked) owner
 * writes to aquariums/{id}, so a Firestore trigger logs them and tells the
 * tank's owners and assigned caretakers. The editor is `updatedBy` when the
 * write changed it (rules: must equal request.auth.uid); clients that do not
 * send it are logged as "an owner" unless the org has exactly one owner.
 */
export const THRESHOLD_FIELDS = ['minTemp', 'maxTemp', 'minPh', 'maxPh', 'minLevel', 'minQuality', 'minTdsPpm', 'maxTdsPpm'] as const;

export function diffAquariumSettings(before: Record<string, unknown>, after: Record<string, unknown>) {
  const thresholds = THRESHOLD_FIELDS.filter((field) => stableStringify(before[field] ?? null) !== stableStringify(after[field] ?? null));
  const automation = stableStringify(before.automationSettings ?? null) !== stableStringify(after.automationSettings ?? null);
  return { thresholds, automation };
}

export async function recordAquariumSettingsChange(
  dependencies: { firestore: Firestore; sender?: NotificationSender | null; now?: () => number },
  aquariumId: string,
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
  eventId: string
) {
  if (!before || !after) return { logged: false as const };
  const { thresholds, automation } = diffAquariumSettings(before, after);
  if (thresholds.length === 0 && !automation) return { logged: false as const };
  const { firestore } = dependencies;
  const now = dependencies.now?.() ?? Date.now();
  const orgId = typeof after.orgId === 'string' ? after.orgId : null;
  let actorUid = typeof after.updatedBy === 'string' && after.updatedBy !== before.updatedBy ? after.updatedBy : null;
  if (!actorUid) {
    const owners = orgId ? await orgOwnerUids(firestore, orgId) : typeof after.ownerId === 'string' ? [after.ownerId] : [];
    if (owners.length === 1) actorUid = owners[0];
  }
  const actor = await actorProfile(firestore, actorUid, orgId);
  const tankName = String(after.name ?? 'Aquarium');
  const parts = [
    ...(thresholds.length ? [`thresholds (${thresholds.join(', ')})`] : []),
    ...(automation ? ['automation settings'] : []),
  ];
  const auditRef = firestore.doc(`audit_logs/aqset_${eventId}`);
  try {
    await addAudit(firestore, {
      actorUid,
      actorName: actor.name ?? 'An owner',
      actorRole: actorUid ? actor.role : 'owner',
      action: automation && !thresholds.length ? 'aquarium.automation.update' : 'aquarium.thresholds.update',
      module: 'aquarium',
      description: `Changed ${parts.join(' and ')} for ${tankName}`,
      target: `aquariums/${aquariumId}`,
      orgId,
      details: {
        aquariumId,
        thresholds: Object.fromEntries(thresholds.map((field) => [field, { from: before[field] ?? null, to: after[field] ?? null }])),
        automationChanged: automation,
      },
      at: now,
    }, auditRef);
  } catch (error) {
    if ((error as { code?: number }).code === 6) return { logged: false as const, reason: 'duplicate' };
    throw error;
  }
  const recipients = await aquariumRecipients(firestore, after);
  await safeNotify(dependencies, recipients.map((recipient) => recipient.uid), {
    orgId,
    type: 'activity',
    title: `${automation && !thresholds.length ? 'Automation' : 'Thresholds'} changed: ${tankName}`,
    body: `${actor.name ?? 'An owner'} changed ${parts.join(' and ')}.`,
    severity: 'info',
    link: { page: automation && !thresholds.length ? 'automation' : 'aquariums', aquariumId },
    sourceAuditId: auditRef.id,
    dedupeKey: `audit:${auditRef.id}`,
  });
  return { logged: true as const, auditId: auditRef.id };
}
