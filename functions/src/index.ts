import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getDatabase } from 'firebase-admin/database';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { getStorage } from 'firebase-admin/storage';
import { onDocumentCreated, onDocumentUpdated, onDocumentWritten } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { onValueWritten } from 'firebase-functions/v2/database';
import { defineBoolean, defineSecret, defineString } from 'firebase-functions/params';
import { setGlobalOptions } from 'firebase-functions/v2';
import { FUNCTIONS_REGION, RTDB_TRIGGER_REGION } from './region.js';
import { runDemoSimulator } from './demoSimulator.js';
import { ADMIN_MFA_MESSAGE, adminMfaSatisfied } from './mfaPolicy.js';
import {
  reconcileAuthorization,
  ensureUserVerificationPolicy,
  syncAquariumAuthorization,
  syncUserAuthorization,
  type SyncDependencies,
} from './authorizationSync.js';
import {
  MutationError,
  prepareAquariumDeletion as prepareAquariumDeletionCore,
  revokeUserAccount as revokeUserAccountCore,
  transferAquariumOwnership as transferAquariumOwnershipCore,
  updateUserRoleTrusted as updateUserRoleTrustedCore,
  type MutationActor,
  type TrustedMutationDependencies,
} from './trustedMutations.js';
import { ingestTelemetry } from './telemetryIngest.js';
import {
  acceptInvite as acceptInviteCore,
  claimDevice as claimDeviceCore,
  createInvite as createInviteCore,
  removeMember as removeMemberCore,
  revokeInvite as revokeInviteCore,
  setMemberRole as setMemberRoleCore,
  setOrganizationStatus as setOrganizationStatusCore,
  updateCaretakerAssignments as updateCaretakerAssignmentsCore,
  type OrgActor,
  type OrgDependencies,
} from './orgAccess.js';
import { checkDeviceHeartbeats, refreshCleaningSchedule, runDailyCleaningCheck } from './scheduledChecks.js';
import { logMaintenance as logMaintenanceCore } from './maintenance.js';
import { deviceHardwareSetup as deviceHardwareSetupCore } from './hardwareSetup.js';
import { approveRuleConfig as approveRuleConfigCore, saveRuleConfig as saveRuleConfigCore } from './ruleAdmin.js';
import { markUnansweredCommands, recordAck, recordCommand } from './commandLog.js';
import {
  createFcmSender,
  createOutboxSender,
  notifyAlert,
  notifyCleaningRecommendation,
  type NotificationSender,
} from './notifications.js';
import { generateReportForMember, generateScheduledReports, type ReportDependencies } from './reports/generate.js';
import {
  changeTempPassword as changeTempPasswordCore,
  createUserAccount as createUserAccountCore,
  disableExpiredTempAccounts,
  MUST_CHANGE_MESSAGE,
  resendTempPassword as resendTempPasswordCore,
  type TempAccountDependencies,
} from './tempAccounts.js';
import { emulatorTransport, sendEmail as sendEmailCore, type SendEmailOptions } from './email/sendEmail.js';
import { renderEmail } from './email/layout.js';
import { AuthEventError, recordAuthEventCore } from './authEvents.js';
import { recordAquariumSettingsChange } from './aquariumChanges.js';
import { addAudit, orgOwnerUids } from './audit.js';
import { safeNotify } from './notifications.js';
import {
  AuthEmailError,
  checkActionLinkCore,
  markActionLinkUsedCore,
  requestPasswordResetCore,
  sendVerificationEmailCore,
  type AuthEmailDependencies,
} from './email/authEmails.js';

// Must run before any function below is defined (docs/migration-live.md §2).
setGlobalOptions({ region: FUNCTIONS_REGION });

if (getApps().length === 0) {
  initializeApp();
}

const dependencies: SyncDependencies = {
  firestore: getFirestore(),
  database: getDatabase(),
};

const trustedMutationDependencies: TrustedMutationDependencies = {
  ...dependencies,
  auth: getAuth(),
};

const supportEmail = defineString('SMARTAQUA_SUPPORT_EMAIL', {
  description: 'Gmail address that receives SmartAqua Pro user support messages.',
  default: 'smartaquapro98@gmail.com',
});

type CallableData = Record<string, unknown>;

// Sprint 5: false until every platform admin has enrolled TOTP (docs/migration-live.md §8).
const requirePlatformAdminMfa = defineBoolean('REQUIRE_PLATFORM_ADMIN_MFA', {
  default: false,
  description: 'Refuse platform-admin callable requests whose sign-in did not use a TOTP second factor.',
});

function assertAdminMfa(request: CallableRequest<CallableData>) {
  if (request.auth && !adminMfaSatisfied(request.auth.token as Parameters<typeof adminMfaSatisfied>[0], requirePlatformAdminMfa.value())) {
    throw new HttpsError('permission-denied', ADMIN_MFA_MESSAGE);
  }
}

// Accounts still on a temporary password may only call changeTempPassword.
function assertPasswordChanged(request: CallableRequest<CallableData>) {
  if (request.auth?.token.mustChangePassword === true) {
    throw new HttpsError('permission-denied', MUST_CHANGE_MESSAGE);
  }
}

function requireCallableActor(request: CallableRequest<CallableData>): MutationActor {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication is required.');
  }
  assertPasswordChanged(request);
  assertAdminMfa(request);

  return {
    uid: request.auth.uid,
    emailVerified: request.auth.token.email_verified === true,
  };
}

function requireCallableString(
  data: CallableData,
  field: string
) {
  const value = data[field];
  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpsError('invalid-argument', `${field} is required.`);
  }
  return value.trim();
}

function callableFailure(error: unknown): never {
  if (error instanceof HttpsError) {
    throw error;
  }
  if (error instanceof MutationError) {
    throw new HttpsError(error.code, error.message);
  }

  logger.error('Trusted mutation failed unexpectedly.', { error });
  throw new HttpsError('internal', 'The trusted operation could not be completed.');
}

// Task 1C: a prepared aquarium deletion unbinds its device: log it and tell the org's owners.
async function recordDeviceRemoved(actorUid: string, aquariumId: string, aquarium: Record<string, unknown>, operationId: string) {
  try {
    const firestore = dependencies.firestore;
    const orgId = typeof aquarium.orgId === 'string' ? aquarium.orgId : null;
    const profile = await firestore.doc(`users/${actorUid}`).get();
    const actorName = (profile.get('name') as string | undefined) ?? null;
    const name = String(aquarium.name ?? aquariumId);
    const device = typeof aquarium.deviceId === 'string' ? aquarium.deviceId : 'its device';
    const ref = firestore.doc(`audit_logs/devrm_${operationId}`.slice(0, 1400));
    const existing = await ref.get();
    if (existing.exists) return;
    await addAudit(firestore, {
      actorUid, actorName, actorRole: profile.get('role') === 'Admin' ? 'platform_admin' : 'owner',
      action: 'device.remove', module: 'device', description: `Removed ${name} and unbound ${device}`,
      target: `aquariums/${aquariumId}`, orgId, details: { aquariumId, deviceId: aquarium.deviceId ?? null, operationId }, at: Date.now(),
    }, ref);
    const owners = orgId ? await orgOwnerUids(firestore, orgId) : typeof aquarium.ownerId === 'string' ? [aquarium.ownerId] : [];
    await safeNotify({ firestore, sender: sender() }, owners, {
      orgId, type: 'device', title: 'Device removed', body: `${actorName ?? 'An owner'} removed ${name} (${device}).`,
      severity: 'info', link: { page: 'aquariums' }, sourceAuditId: ref.id, dedupeKey: `audit:${ref.id}`,
    });
  } catch (error) {
    logger.error('Device removal audit failed.', { aquariumId, error: error instanceof Error ? error.message : String(error) });
  }
}

const callableOptions = {
  timeoutSeconds: 60,
  maxInstances: 10,
  concurrency: 10,
};

export const transferAquariumOwnership = onCall<CallableData>(
  callableOptions,
  async (request) => {
    const actor = requireCallableActor(request);
    try {
      const result = await transferAquariumOwnershipCore(
        trustedMutationDependencies,
        actor,
        {
          aquariumId: requireCallableString(request.data, 'aquariumId'),
          newOwnerUid: requireCallableString(request.data, 'newOwnerUid'),
          idempotencyKey: requireCallableString(request.data, 'idempotencyKey'),
        }
      );
      logger.info('Trusted aquarium ownership transfer completed.', {
        actorUid: actor.uid,
        ...result,
      });
      return result;
    } catch (error) {
      return callableFailure(error);
    }
  }
);

export const prepareAquariumDeletion = onCall<CallableData>(
  callableOptions,
  async (request) => {
    const actor = requireCallableActor(request);
    try {
      const aquariumId = requireCallableString(request.data, 'aquariumId');
      // Read before the deletion clears the owner fields (Task 1C device removed).
      const before = (await dependencies.firestore.doc(`aquariums/${aquariumId}`).get()).data();
      const result = await prepareAquariumDeletionCore(
        trustedMutationDependencies,
        actor,
        {
          aquariumId,
          idempotencyKey: requireCallableString(request.data, 'idempotencyKey'),
        }
      );
      logger.info('Trusted aquarium deletion preparation completed.', {
        actorUid: actor.uid,
        ...result,
      });
      if (before && result.status === 'prepared') await recordDeviceRemoved(actor.uid, aquariumId, before, result.operationId);
      return result;
    } catch (error) {
      return callableFailure(error);
    }
  }
);

export const updateUserRoleTrusted = onCall<CallableData>(
  callableOptions,
  async (request) => {
    const actor = requireCallableActor(request);
    const role = requireCallableString(request.data, 'role');
    if (role !== 'User' && role !== 'Admin') {
      throw new HttpsError('invalid-argument', 'role is invalid.');
    }
    try {
      const result = await updateUserRoleTrustedCore(
        trustedMutationDependencies,
        actor,
        {
          targetUid: requireCallableString(request.data, 'targetUid'),
          role,
          idempotencyKey: requireCallableString(request.data, 'idempotencyKey'),
        }
      );
      logger.info('Trusted user role update completed.', {
        actorUid: actor.uid,
        ...result,
      });
      return result;
    } catch (error) {
      return callableFailure(error);
    }
  }
);

export const revokeUserAccount = onCall<CallableData>(
  callableOptions,
  async (request) => {
    const actor = requireCallableActor(request);
    try {
      const result = await revokeUserAccountCore(
        trustedMutationDependencies,
        actor,
        {
          targetUid: requireCallableString(request.data, 'targetUid'),
          idempotencyKey: requireCallableString(request.data, 'idempotencyKey'),
        }
      );
      logger.info('Trusted user revocation completed.', {
        actorUid: actor.uid,
        ...result,
      });
      return result;
    } catch (error) {
      return callableFailure(error);
    }
  }
);

// ---------------------------------------------------------------------------
// Sprint 3: organizations, device claiming, caretaker invites (orgAccess.ts)
// ---------------------------------------------------------------------------

// HMAC pepper for device claim codes. Set with
// `firebase functions:secrets:set CLAIM_CODE_PEPPER`; the emulator reads
// functions/.secret.local (gitignored). Never commit it.
const claimCodePepper = defineSecret('CLAIM_CODE_PEPPER');

// Brevo transactional email (Task 1A). Set with
// `firebase functions:secrets:set BREVO_API_KEY`; the emulator reads
// functions/.secret.local. The sender must be a verified Brevo sender.
const brevoApiKey = defineSecret('BREVO_API_KEY');
const mailFromName = defineString('SMARTAQUA_MAIL_FROM_NAME', {
  default: 'SmartAqua Pro',
  description: 'Display name on SmartAqua Pro emails.',
});
// Empty default so emulators load; sendEmail refuses to send until it is set.
const mailFromEmail = defineString('SMARTAQUA_MAIL_FROM_EMAIL', {
  default: '',
  description: 'Verified Brevo sender address for SmartAqua Pro emails.',
});
// Base URL of the web app's /auth/action page. Only overridden for local testing.
const appBaseUrl = defineString('SMARTAQUA_APP_URL', {
  default: 'https://smartaqua-pro.vercel.app',
  description: 'Public web app URL used in email action links.',
});

// Reusable sender for every SmartAqua Pro email (verification, reset, support, later temp passwords and notifications).
function sendEmail(to: string, subject: string, html: string, text: string, options?: SendEmailOptions) {
  // Emulator: log instead of calling Brevo; the text is kept in dev_email_outbox
  // (closed to clients by the rules) so local testers can read a temporary password.
  const emulator = emulatorTransport(process.env, (mail) => dependencies.firestore.collection('dev_email_outbox').add({ ...mail, createdAt: Date.now() }));
  return sendEmailCore(
    { apiKey: emulator ? '' : brevoApiKey.value(), fromName: mailFromName.value(), fromEmail: mailFromEmail.value().trim(), emulator },
    to, subject, html, text, options
  );
}

function authEmailDependencies(): AuthEmailDependencies {
  return {
    auth: trustedMutationDependencies.auth,
    firestore: dependencies.firestore,
    send: (to, subject, html, text) => sendEmail(to, subject, html, text),
    appBaseUrl: appBaseUrl.value(),
  };
}

function authEmailFailure(error: unknown): never {
  if (error instanceof HttpsError) throw error;
  if (error instanceof AuthEmailError) throw new HttpsError(error.code, error.message);
  logger.error('Auth email failed unexpectedly.', { error: error instanceof Error ? error.message : String(error) });
  throw new HttpsError('internal', 'The email could not be sent.');
}

const emailCallableOptions = { ...callableOptions, secrets: [brevoApiKey] };

// Signed-in, not yet verified. Contract (web + mobile): no input;
// returns { status: 'sent' | 'already-verified' }.
export const sendVerificationEmail = onCall<CallableData>(emailCallableOptions, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Authentication is required.');
  if (request.auth.token.principalType === 'device') {
    throw new HttpsError('permission-denied', 'Devices cannot call this operation.');
  }
  assertPasswordChanged(request);
  try {
    const result = await sendVerificationEmailCore(authEmailDependencies(), {
      uid: request.auth.uid,
      email: typeof request.auth.token.email === 'string' ? request.auth.token.email : null,
      emailVerified: request.auth.token.email_verified === true,
    });
    logger.info('sendVerificationEmail completed.', { actorUid: request.auth.uid, status: result.status });
    return result;
  } catch (error) {
    return authEmailFailure(error);
  }
});

// No auth (the link holder may be signed out). Contract: { t, oobCode } ->
// { status: 'valid', mode } | { status: 'expired' | 'used' | 'invalid' }.
export const checkActionLink = onCall<CallableData>(callableOptions, async (request) => {
  assertPasswordChanged(request);
  try {
    return await checkActionLinkCore(authEmailDependencies(), request.data ?? {});
  } catch (error) {
    return authEmailFailure(error);
  }
});

// No auth. Contract: { t, oobCode } -> { status: 'marked' | 'used' | 'invalid' }.
export const markActionLinkUsed = onCall<CallableData>(callableOptions, async (request) => {
  assertPasswordChanged(request);
  try {
    return await markActionLinkUsedCore(authEmailDependencies(), request.data ?? {});
  } catch (error) {
    return authEmailFailure(error);
  }
});

// No auth. Contract (web + mobile): { email } -> always { ok: true, message }
// unless the email is malformed (invalid-argument).
export const requestPasswordReset = onCall<CallableData>(emailCallableOptions, async (request) => {
  assertPasswordChanged(request);
  try {
    return await requestPasswordResetCore(authEmailDependencies(), request.data ?? {}, (error) => {
      logger.error('Password reset email failed.', { error: error instanceof Error ? error.message : String(error) });
    });
  } catch (error) {
    return authEmailFailure(error);
  }
});

function requireOrgActor(request: CallableRequest<CallableData>): OrgActor {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication is required.');
  }
  const token = request.auth.token;
  if (token.principalType === 'device') {
    throw new HttpsError('permission-denied', 'Devices cannot call this operation.');
  }
  assertPasswordChanged(request);
  assertAdminMfa(request);
  return {
    uid: request.auth.uid,
    email: typeof token.email === 'string' ? token.email : null,
    emailVerified: token.email_verified === true,
    platformAdmin: token.platformAdmin === true,
  };
}

function orgDependencies(): OrgDependencies {
  return { ...trustedMutationDependencies, claimCodePepper: claimCodePepper.value(), sender: sender() };
}

function orgCallable<T>(
  name: string,
  handler: (dependencies: OrgDependencies, actor: OrgActor, data: CallableData) => Promise<T>
) {
  return onCall<CallableData>({ ...callableOptions, secrets: [claimCodePepper] }, async (request) => {
    const actor = requireOrgActor(request);
    try {
      const result = await handler(orgDependencies(), actor, request.data ?? {});
      logger.info(`${name} completed.`, { actorUid: actor.uid });
      return result;
    } catch (error) {
      return callableFailure(error);
    }
  });
}

export const claimDevice = orgCallable('claimDevice', (deps, actor, data) =>
  claimDeviceCore(deps, actor, {
    deviceId: data.deviceId,
    claimCode: data.claimCode,
    aquariumName: data.aquariumName,
    orgName: data.orgName,
    orgId: data.orgId,
  })
);

export const createInvite = orgCallable('createInvite', (deps, actor, data) =>
  createInviteCore(deps, actor, { orgId: data.orgId, email: data.email, aquariumIds: data.aquariumIds })
);

export const acceptInvite = orgCallable('acceptInvite', (deps, actor, data) =>
  acceptInviteCore(deps, actor, { token: data.token })
);

export const revokeInvite = orgCallable('revokeInvite', (deps, actor, data) =>
  revokeInviteCore(deps, actor, { inviteId: data.inviteId })
);

export const removeMember = orgCallable('removeMember', (deps, actor, data) =>
  removeMemberCore(deps, actor, { orgId: data.orgId, uid: data.uid })
);

export const setMemberRole = orgCallable('setMemberRole', (deps, actor, data) =>
  setMemberRoleCore(deps, actor, { orgId: data.orgId, uid: data.uid, role: data.role })
);

export const updateCaretakerAssignments = orgCallable('updateCaretakerAssignments', (deps, actor, data) =>
  updateCaretakerAssignmentsCore(deps, actor, { orgId: data.orgId, uid: data.uid, aquariumIds: data.aquariumIds })
);

export const setOrganizationStatus = orgCallable('setOrganizationStatus', (deps, actor, data) =>
  setOrganizationStatusCore(deps, actor, { orgId: data.orgId, status: data.status, reason: data.reason })
);

// ---------------------------------------------------------------------------
// Task 1B: accounts with a temporary password (tempAccounts.ts). Web + mobile.
// ---------------------------------------------------------------------------
function tempAccountDependencies(): TempAccountDependencies {
  return {
    ...trustedMutationDependencies,
    claimCodePepper: '',
    sender: sender(),
    send: (to, subject, html, text) => sendEmail(to, subject, html, text),
    appBaseUrl: appBaseUrl.value(),
  };
}

// { fullName, email, role: 'owner'|'caretaker', orgId?, orgName?, aquariumIds? }
// -> { uid, orgId, expiresAt, emailSent }
export const createUserAccount = onCall<CallableData>(emailCallableOptions, async (request) => {
  const actor = requireOrgActor(request);
  const data = request.data ?? {};
  try {
    const result = await createUserAccountCore(tempAccountDependencies(), actor, {
      fullName: data.fullName, email: data.email, role: data.role, orgId: data.orgId, orgName: data.orgName, aquariumIds: data.aquariumIds,
    });
    logger.info('createUserAccount completed.', { actorUid: actor.uid, uid: result.uid, emailSent: result.emailSent });
    return result;
  } catch (error) {
    return callableFailure(error);
  }
});

// { uid } -> { uid, expiresAt, emailSent }
export const resendTempPassword = onCall<CallableData>(emailCallableOptions, async (request) => {
  const actor = requireOrgActor(request);
  try {
    const result = await resendTempPasswordCore(tempAccountDependencies(), actor, { uid: request.data?.uid });
    logger.info('resendTempPassword completed.', { actorUid: actor.uid, uid: result.uid, emailSent: result.emailSent });
    return result;
  } catch (error) {
    return callableFailure(error);
  }
});

// { newPassword } -> { changed: true }. Refresh tokens are revoked: sign in again.
export const changeTempPassword = onCall<CallableData>(callableOptions, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Authentication is required.');
  const token = request.auth.token;
  try {
    const result = await changeTempPasswordCore(
      tempAccountDependencies(),
      { uid: request.auth.uid, mustChangePassword: token.mustChangePassword === true, authTimeMs: Number(token.auth_time) * 1000 },
      { newPassword: request.data?.newPassword }
    );
    logger.info('changeTempPassword completed.', { actorUid: request.auth.uid });
    return result;
  } catch (error) {
    return callableFailure(error);
  }
});

export const expireTempAccounts = onSchedule(
  { schedule: 'every day 03:00', timeZone: 'Asia/Manila', retryCount: 1, maxInstances: 1, timeoutSeconds: 300 },
  async () => {
    const result = await disableExpiredTempAccounts(tempAccountDependencies());
    if (result.disabled) logger.info('Expired temporary accounts disabled.', result);
  }
);

// Backup path for the RTDB access mirror: the callables above already sync
// it before returning; these catch any write made another way.
export const syncOrganizationAuthorizationMirror = onDocumentWritten(
  { document: 'organizations/{orgId}', retry: true },
  async (event) => {
    if (event.data?.before.get('status') === event.data?.after.get('status')) return;
    const aquariums = await dependencies.firestore
      .collection('aquariums')
      .where('orgId', '==', event.params.orgId)
      .get();
    for (const aquarium of aquariums.docs) {
      await syncAquariumAuthorization(dependencies, aquarium.id);
    }
  }
);

export const syncMemberAuthorizationMirror = onDocumentWritten(
  { document: 'organizations/{orgId}/members/{uid}', retry: true },
  async (event) => {
    const before = event.data?.before.get('role');
    const after = event.data?.after.get('role');
    if (before === after) return;
    // An owner change touches every tank's coOwnerUids (Sprint 4 co-owners).
    const byOrg = dependencies.firestore.collection('aquariums').where('orgId', '==', event.params.orgId);
    const aquariums = await (before === 'owner' || after === 'owner'
      ? byOrg
      : byOrg.where('caretakerIds', 'array-contains', event.params.uid)
    ).get();
    for (const aquarium of aquariums.docs) {
      await syncAquariumAuthorization(dependencies, aquarium.id);
    }
  }
);

export const queueSupportMessageEmail = onDocumentCreated(
  {
    document: 'support_threads/{threadId}/messages/{messageId}',
    retry: true,
    secrets: [brevoApiKey],
  },
  async (event) => {
    const message = event.data?.data();
    if (!message || message.senderRole !== 'User') {
      return;
    }

    const threadSnapshot = await dependencies.firestore
      .collection('support_threads')
      .doc(event.params.threadId)
      .get();

    if (!threadSnapshot.exists) {
      logger.warn('Support email was not queued because its thread was missing.', {
        eventId: event.id,
        threadId: event.params.threadId,
      });
      return;
    }

    const thread = threadSnapshot.data() ?? {};
    const destination = supportEmail.value().trim();
    if (!destination) {
      logger.error('SMARTAQUA_SUPPORT_EMAIL is not configured.', {
        eventId: event.id,
        threadId: event.params.threadId,
      });
      throw new Error('The SmartAqua Pro support email destination is not configured.');
    }

    const ownerName = readString(thread.ownerName) ?? 'SmartAqua Pro user';
    const ownerEmail = readString(thread.ownerEmail);
    const subject = readString(thread.subject) ?? 'Support request';
    const body = readString(message.body) ?? '';

    // Retries must not resend: a delivery marker is written after a successful send.
    const deliveryRef = dependencies.firestore.collection('email_deliveries').doc(event.id);
    if ((await deliveryRef.get()).exists) return;

    const lines = [
      `From: ${ownerName}${ownerEmail ? ` <${ownerEmail}>` : ''}`,
      `Ticket: ${event.params.threadId}`,
    ];
    const rendered = renderEmail({
      heading: `Support request: ${subject}`,
      paragraphs: [...lines, body],
      footerNote: 'Reply from the SmartAqua Pro admin support inbox so the user receives an in-app notification.',
    });
    // Kept equal to the previous Trigger Email plain text body.
    const text = [...lines, '', body, '', 'Reply from the SmartAqua Pro admin support inbox so the user receives an in-app notification.'].join('\n');
    await sendEmail(
      destination,
      `[SmartAqua Pro Support] ${subject}`,
      rendered.html,
      text,
      ownerEmail ? { replyTo: { email: ownerEmail, name: ownerName }, tags: ['support'] } : { tags: ['support'] }
    );
    await deliveryRef.set({
      kind: 'support',
      supportThreadId: event.params.threadId,
      supportMessageId: event.params.messageId,
      sentAt: Date.now(),
    });

    logger.info('Support message emailed.', {
      eventId: event.id,
      threadId: event.params.threadId,
      messageId: event.params.messageId,
    });
  }
);

function readString(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readRole(value: unknown) {
  return value === 'User' || value === 'Admin' ? value : null;
}

export const syncUserAuthorizationMirror = onDocumentWritten(
  {
    document: 'users/{uid}',
    retry: true,
  },
  async (event) => {
    const beforeRole = readRole(event.data?.before.get('role'));
    const afterRole = readRole(event.data?.after.get('role'));

    if (event.data?.before.exists && event.data.after.exists && beforeRole === afterRole) {
      return;
    }

    try {
      if (event.data?.after.exists) {
        await ensureUserVerificationPolicy(dependencies.firestore, event.params.uid);
      }
      const result = await syncUserAuthorization(dependencies, event.params.uid);
      logger.info('User authorization mirror synchronized.', {
        eventId: event.id,
        ...result,
      });
    } catch (error) {
      logger.error('User authorization mirror synchronization failed.', {
        eventId: event.id,
        uid: event.params.uid,
        error,
      });
      throw error;
    }
  }
);

export const syncUserVerificationPolicyMirror = onDocumentWritten(
  {
    document: 'authorization_user_policies/{uid}',
    retry: true,
  },
  async (event) => {
    try {
      const result = await syncUserAuthorization(dependencies, event.params.uid);
      logger.info('User verification policy authorization mirror synchronized.', result);
    } catch (error) {
      logger.error('User verification policy mirror synchronization failed.', {
        uid: event.params.uid,
        error,
      });
      throw error;
    }
  }
);

export const syncAquariumAuthorizationMirror = onDocumentWritten(
  {
    document: 'aquariums/{aquariumId}',
    retry: true,
  },
  async (event) => {
    const beforeOwner = readString(event.data?.before.get('ownerId'));
    const afterOwner = readString(event.data?.after.get('ownerId'));
    const accessKey = (snapshot: { get(field: string): unknown } | undefined) =>
      JSON.stringify([
        readString(snapshot?.get('orgId')),
        [...((snapshot?.get('caretakerIds') as string[] | undefined) ?? [])].sort(),
      ]);
    const ownerChanged = beforeOwner !== afterOwner;

    if (
      event.data?.before.exists &&
      event.data.after.exists &&
      !ownerChanged &&
      accessKey(event.data.before) === accessKey(event.data.after)
    ) {
      return;
    }

    try {
      // A caretaker/org change only narrows or widens one list; only an owner
      // change needs the transitioning step.
      const result = await syncAquariumAuthorization(
        dependencies,
        event.params.aquariumId,
        { transitionBeforeActivation: ownerChanged }
      );
      logger.info('Aquarium authorization mirror synchronized.', {
        eventId: event.id,
        ...result,
      });
    } catch (error) {
      logger.error('Aquarium authorization mirror synchronization failed.', {
        eventId: event.id,
        aquariumId: event.params.aquariumId,
        error,
      });
      throw error;
    }
  }
);

export const reconcileAuthorizationMirror = onSchedule(
  {
    schedule: 'every 24 hours',
    retryCount: 3,
    maxInstances: 1,
    timeoutSeconds: 540,
  },
  async (event) => {
    try {
      const result = await reconcileAuthorization(dependencies);
      logger.info('Authorization mirror reconciliation completed.', {
        scheduleTime: event.scheduleTime,
        ...result,
      });
    } catch (error) {
      logger.error('Authorization mirror reconciliation failed.', {
        scheduleTime: event.scheduleTime,
        error,
      });
      throw error;
    }
  }
);

// Device contract decision 6 + Sprint 2 rules engine: validate, evaluate,
// reconcile alerts/recommendations, sampled history, condition summary.
// See docs/rule-engine.md. Firestore is written only when something changes.
export const ingestDeviceTelemetry = onValueWritten(
  { ref: '/devices/{aquariumId}/telemetry', region: RTDB_TRIGGER_REGION },
  async (event) => {
    if (!event.data.after.exists()) {
      return;
    }
    const aquariumId = event.params.aquariumId;
    const result = await ingestTelemetry(
      { firestore: dependencies.firestore },
      aquariumId,
      event.data.after.val(),
      event.data.before.exists() ? event.data.before.val() : undefined
    );
    if (!result.ingested) {
      logger.warn('Telemetry not ingested.', { aquariumId, reason: result.reason });
    } else if (result.firestoreWrites > 0) {
      logger.info('Telemetry evaluated.', {
        aquariumId,
        classification: result.classification,
        sampleReason: result.sampleReason,
        alertOperations: result.alertOperations,
        firestoreWrites: result.firestoreWrites,
      });
    }
  }
);

// Every minute: device_offline alerts from a stale RTDB updatedAt (60 s window).
export const checkDeviceHeartbeat = onSchedule(
  { schedule: 'every 1 minutes', retryCount: 0, maxInstances: 1, timeoutSeconds: 50 },
  async () => {
    const result = await checkDeviceHeartbeats(dependencies);
    if (result.opened > 0 || result.resolved > 0) {
      logger.info('Device heartbeat changes.', result);
    }
  }
);

// Daily: next-cleaning schedule and cleaning_due recommendations.
export const checkCleaningSchedule = onSchedule(
  { schedule: 'every day 06:00', timeZone: 'Asia/Manila', retryCount: 1, maxInstances: 1, timeoutSeconds: 300 },
  async () => {
    const result = await runDailyCleaningCheck({ firestore: dependencies.firestore });
    logger.info('Cleaning schedule check completed.', result);
  }
);

// A logged cleaning starts a new cleaning cycle (logging UI arrives in Sprint 4;
// maintenance_actions are trusted-writes only until then).
export const onMaintenanceActionLogged = onDocumentCreated(
  { document: 'maintenance_actions/{actionId}' },
  async (event) => {
    const action = event.data?.data();
    if (!action || action.actionType !== 'cleaning' || typeof action.aquariumId !== 'string') {
      return;
    }
    await refreshCleaningSchedule({ firestore: dependencies.firestore }, action.aquariumId, { resolvePendingCleaning: true });
  }
);

// ---------------------------------------------------------------------------
// Sprint 4: maintenance logging, command log, push notifications
// ---------------------------------------------------------------------------

// FR20: owners and assigned caretakers log maintenance; a linked
// recommendation becomes 'applied'; a cleaning starts a new cleaning cycle
// through onMaintenanceActionLogged above.
export const deviceHardwareSetup = onCall<CallableData>(callableOptions, async (request) => {
  const actor = requireOrgActor(request);
  const data = request.data ?? {};
  try {
    return await deviceHardwareSetupCore({ firestore: dependencies.firestore }, actor, {
      aquariumId: data.aquariumId, mode: data.mode, inventory: data.inventory, confirmed: data.confirmed,
    });
  } catch (error) { return callableFailure(error); }
});

export const logMaintenance = onCall<CallableData>(callableOptions, async (request) => {
  const actor = requireOrgActor(request);
  try {
    const data = request.data ?? {};
    const result = await logMaintenanceCore({ firestore: dependencies.firestore }, actor, {
      aquariumId: data.aquariumId,
      type: data.type,
      waterChangePercent: data.waterChangePercent,
      notes: data.notes,
      performedAt: data.performedAt,
      recommendationId: data.recommendationId,
    });
    logger.info('logMaintenance completed.', { actorUid: actor.uid, aquariumId: result.aquariumId });
    return result;
  } catch (error) {
    return callableFailure(error);
  }
});

// FR17/FR19: command_logs from the RTDB latest command and acknowledgement.
export const logDeviceCommand = onValueWritten(
  { ref: '/devices/{aquariumId}/commands/latest', region: RTDB_TRIGGER_REGION },
  async (event) => {
    if (!event.data.after.exists()) return;
    const result = await recordCommand({ firestore: dependencies.firestore, sender: sender() }, event.params.aquariumId, event.data.after.val());
    if (!result.recorded && result.reason !== 'duplicate') logger.warn('Command not logged.', { aquariumId: event.params.aquariumId, reason: result.reason });
  }
);

export const logDeviceCommandAck = onValueWritten(
  { ref: '/devices/{aquariumId}/commandAck/latest', region: RTDB_TRIGGER_REGION },
  async (event) => {
    if (!event.data.after.exists()) return;
    const command = await dependencies.database.ref(`/devices/${event.params.aquariumId}/commands/latest`).get();
    const result = await recordAck(
      { firestore: dependencies.firestore, sender: sender() },
      event.params.aquariumId,
      event.data.after.val(),
      command.val()
    );
    if (!result.updated && result.reason !== 'already_final') logger.warn('Command ack not logged.', { aquariumId: event.params.aquariumId, reason: result.reason });
  }
);

// Pending commands with no acknowledgement after 30 s become no_response.
// A timeout remains neutral because a lost acknowledgement cannot prove whether
// the physical equipment acted. Repository firmware now sends terminal acks.
export const checkCommandAcks = onSchedule(
  { schedule: 'every 1 minutes', retryCount: 0, maxInstances: 1, timeoutSeconds: 50 },
  async () => {
    const result = await markUnansweredCommands({ firestore: dependencies.firestore, sender: sender() });
    if (result.marked > 0) logger.info('Commands without acknowledgement.', result);
  }
);

// FR15: FCM cannot be emulated; in the Functions emulator the sender writes
// dev_notification_outbox instead (docs/notifications.md).
let notificationSender: NotificationSender | null = null;
function sender() {
  notificationSender ??= process.env.FUNCTIONS_EMULATOR === 'true'
    ? createOutboxSender(dependencies.firestore)
    : createFcmSender(getMessaging());
  return notificationSender;
}

export const notifyAlertRecord = onDocumentWritten(
  { document: 'alert_records/{alertId}', retry: false },
  async (event) => {
    const after = event.data?.after;
    if (!after?.exists) return;
    const requestedAt = after.get('notifyRequestedAt');
    // Most writes are repeats (occurrences/lastSeenAt): nothing new to send.
    if (typeof requestedAt !== 'number' || after.get('notifiedForRequestAt') === requestedAt || after.get('status') === 'resolved') return;
    const result = await notifyAlert({ firestore: dependencies.firestore, sender: sender() }, event.params.alertId);
    if (result.sent) {
      logger.info('Alert notification sent.', { alertId: event.params.alertId, recipients: result.targeted.length, delivered: result.delivered, failed: result.failures.length });
    }
  }
);

export const notifyCleaningReminder = onDocumentCreated(
  { document: 'recommendations/{recommendationId}' },
  async (event) => {
    const ruleId = event.data?.get('ruleId');
    if (ruleId !== 'cleaning_due' && ruleId !== 'cleaning_due_early') return;
    await notifyCleaningRecommendation({ firestore: dependencies.firestore, sender: sender() }, event.params.recommendationId);
  }
);

// Task 1C: threshold / automation edits (direct owner writes) -> audit + notify.
export const logAquariumSettingsChange = onDocumentUpdated(
  { document: 'aquariums/{aquariumId}', retry: false },
  async (event) => {
    const result = await recordAquariumSettingsChange(
      { firestore: dependencies.firestore, sender: sender() },
      event.params.aquariumId,
      event.data?.before.data(),
      event.data?.after.data(),
      event.id
    );
    if (result.logged) logger.info('Aquarium settings change logged.', { aquariumId: event.params.aquariumId });
  }
);

// Task 1C contract (web + mobile):
//   signed in:  { type: 'login' | 'logout' | 'password_changed' }
//   link holder (auth optional): { type: 'email_verified' | 'password_reset_completed', t, oobCode }
//   -> { recorded: true, auditIds: string[] } | { recorded: false, reason }
export const recordAuthEvent = onCall<CallableData>(callableOptions, async (request) => {
  // Sign-ins on a temporary password are still logged; every other event waits.
  if (request.data?.type !== 'login' && request.data?.type !== 'logout') assertPasswordChanged(request);
  try {
    return await recordAuthEventCore(
      { firestore: dependencies.firestore, auth: trustedMutationDependencies.auth, sender: sender() },
      request.auth ? { uid: request.auth.uid, principalType: request.auth.token.principalType } : null,
      request.data ?? {}
    );
  } catch (error) {
    if (error instanceof AuthEventError) throw new HttpsError(error.code, error.message);
    logger.error('recordAuthEvent failed.', { error: error instanceof Error ? error.message : String(error) });
    throw new HttpsError('internal', 'The event could not be recorded.');
  }
});

// FR13 admin side: rules & species editor (platform admin only, audited).
export const saveRuleConfig = onCall<CallableData>(callableOptions, async (request) => {
  const actor = requireOrgActor(request);
  try {
    const data = request.data ?? {};
    return await saveRuleConfigCore({ firestore: dependencies.firestore }, actor, { kind: data.kind, id: data.id, data: data.data });
  } catch (error) {
    return callableFailure(error);
  }
});

export const approveRuleConfig = onCall<CallableData>(callableOptions, async (request) => {
  const actor = requireOrgActor(request);
  try {
    const data = request.data ?? {};
    return await approveRuleConfigCore({ firestore: dependencies.firestore }, actor, { kind: data.kind, id: data.id });
  } catch (error) {
    return callableFailure(error);
  }
});

// ---------------------------------------------------------------------------
// Sprint 5: monitoring reports with PDF and CSV export (FR21)
// ---------------------------------------------------------------------------
function reportDependencies(): ReportDependencies {
  return { firestore: dependencies.firestore, bucket: getStorage().bucket(), sender: sender() };
}

// On demand: owners and assigned caretakers of the tank (requireAquariumMember).
export const generateMonitoringReport = onCall<CallableData>(
  { ...callableOptions, timeoutSeconds: 120, memory: '512MiB' },
  async (request) => {
    const actor = requireOrgActor(request);
    try {
      const data = request.data ?? {};
      const result = await generateReportForMember(reportDependencies(), actor, {
        aquariumId: data.aquariumId,
        reportType: data.reportType,
        startDate: data.startDate,
        endDate: data.endDate,
      });
      logger.info('Monitoring report generated.', { actorUid: actor.uid, aquariumId: result.aquariumId, reportId: result.reportId });
      return result;
    } catch (error) {
      return callableFailure(error);
    }
  }
);

// Weekly (Monday 07:00) and monthly (1st, 07:00) reports, Asia/Manila time.
export const weeklyMonitoringReports = onSchedule(
  { schedule: '0 7 * * 1', timeZone: 'Asia/Manila', retryCount: 1, maxInstances: 1, timeoutSeconds: 540, memory: '512MiB' },
  async () => {
    const result = await generateScheduledReports(reportDependencies(), 'weekly');
    logger.info('Weekly monitoring reports.', result);
  }
);

export const monthlyMonitoringReports = onSchedule(
  { schedule: '0 7 1 * *', timeZone: 'Asia/Manila', retryCount: 1, maxInstances: 1, timeoutSeconds: 540, memory: '512MiB' },
  async () => {
    const result = await generateScheduledReports(reportDependencies(), 'monthly');
    logger.info('Monthly monitoring reports.', result);
  }
);

// Demo accounts only (demoSimulator.ts). Two passes 30 s apart keep the demo
// tanks inside the 60 s online window.
export const demoTelemetrySimulator = onSchedule(
  { schedule: 'every 1 minutes', retryCount: 0, maxInstances: 1, timeoutSeconds: 55 },
  async () => {
    await runDemoSimulator(dependencies);
    await new Promise((resolve) => setTimeout(resolve, 30_000));
    await runDemoSimulator(dependencies);
  }
);
