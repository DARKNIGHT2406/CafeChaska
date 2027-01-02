import crypto from 'node:crypto';
import { normalizePhoneDigits } from './cafeProvisioning';

export const REVERSIBLE_AUDIT_ACTIONS = new Set([
    'platform_update_qr_quota',
    'platform_update_cafe_metadata',
    'platform_suspend_cafe',
    'platform_reactivate_cafe',
    'platform_change_plan',
    'platform_extend_trial',
]);

export const AUDIT_ACTION_LABELS: Record<string, string> = {
    platform_update_qr_quota: 'QR Quota Updated',
    platform_update_cafe_metadata: 'Cafe Profile Updated',
    platform_suspend_cafe: 'Cafe Suspended',
    platform_reactivate_cafe: 'Cafe Reactivated',
    platform_change_plan: 'Plan Changed',
    platform_extend_trial: 'Trial Extended',
    revert: 'Revert Applied',
    platform_add_cafe: 'Cafe Provisioned',
    platform_create_cafe_user: 'Cafe User Created',
    platform_update_cafe_user: 'Cafe User Updated',
    platform_generate_reset_link: 'Reset Link Issued',
    platform_login_success: 'Admin Login',
    platform_login_failed: 'Failed Login',
    platform_2fa_enabled: '2FA Enabled',
    platform_2fa_disabled: '2FA Disabled',
    platform_2fa_recovery_used: '2FA Recovery Used',
};

export function isPlainObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isReversibleAuditEntry(row: {
    action?: string | null;
    beforeState?: unknown;
    afterState?: unknown;
    targetCafeSlug?: string | null;
    revertedByLogId?: string | null;
    isReverted?: boolean;
}): boolean {
    if (!row || !row.action) return false;
    if (!REVERSIBLE_AUDIT_ACTIONS.has(row.action)) return false;
    if (!row.targetCafeSlug) return false;
    if (!isPlainObject(row.beforeState) || !isPlainObject(row.afterState)) return false;
    if (row.isReverted || row.revertedByLogId) return false;
    return true;
}

export function parseAuditDateParam(
    rawValue: string | null | undefined,
    boundary: 'from' | 'to'
): { iso: string | null; error?: string } {
    const trimmed = String(rawValue || '').trim();
    if (!trimmed) return { iso: null };

    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        const suffix = boundary === 'from' ? 'T00:00:00.000+05:30' : 'T23:59:59.999+05:30';
        const parsed = new Date(`${trimmed}${suffix}`);
        if (Number.isNaN(parsed.getTime())) {
            return { iso: null, error: `Invalid "${boundary}" date` };
        }
        return { iso: parsed.toISOString() };
    }

    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
        return { iso: null, error: `Invalid "${boundary}" timestamp` };
    }
    return { iso: parsed.toISOString() };
}

function toNullableIso(value: unknown): string | null {
    if (value === null || value === undefined || value === '') return null;
    const d = value instanceof Date ? value : new Date(String(value));
    if (Number.isNaN(d.getTime())) return null;
    return d.toISOString();
}

function toNullableInt(value: unknown): number | null {
    if (value === null || value === undefined) return null;
    const n = Number(value);
    if (!Number.isInteger(n)) return null;
    return n;
}

export interface AuditRevertResult {
    ok: boolean;
    status: number;
    message: string;
    revertLogId?: string;
    targetLogId?: string;
    targetCafeSlug?: string;
    beforeState?: Record<string, unknown>;
    afterState?: Record<string, unknown>;
}

type SqlTag = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, unknown>[]>;

export async function executeAtomicAuditRevert(
    sql: SqlTag,
    params: {
        logId: string;
        admin: { id: string; email: string };
        ip: string;
        reason: string;
    }
): Promise<AuditRevertResult> {
    const cleanReason = params.reason.replace(/[<>]/g, '').trim();
    if (cleanReason.length < 3) {
        return { ok: false, status: 400, message: 'Revert reason is required (min 3 characters)' };
    }

    let targetRows: Record<string, unknown>[];
    try {
        targetRows = await sql`
            SELECT
                l.id,
                l.action,
                l.target_cafe_slug,
                l.before_state,
                l.after_state,
                l.reverts_log_id,
                (
                    SELECT r.id
                    FROM platform_audit_logs r
                    WHERE r.reverts_log_id = l.id
                    ORDER BY r.created_at DESC
                    LIMIT 1
                ) AS reverted_by_log_id
            FROM platform_audit_logs l
            WHERE l.id = ${params.logId}
            LIMIT 1
        `;
    } catch (err: unknown) {
        const code = (err as { code?: string })?.code;
        if (code === '42703') {
            return {
                ok: false,
                status: 503,
                message: 'Audit revert requires database migration 014. Run npm run migrate first.',
            };
        }
        throw err;
    }

    if (targetRows.length === 0) {
        return { ok: false, status: 404, message: 'Audit log entry not found' };
    }

    const target = targetRows[0];
    const targetAction = String(target.action || '');
    const slug = target.target_cafe_slug ? String(target.target_cafe_slug) : '';
    const beforeState = isPlainObject(target.before_state) ? target.before_state : null;
    const afterState = isPlainObject(target.after_state) ? target.after_state : null;

    if (target.reverted_by_log_id) {
        return { ok: false, status: 409, message: 'This audit log entry has already been reverted' };
    }

    if (!REVERSIBLE_AUDIT_ACTIONS.has(targetAction)) {
        return {
            ok: false,
            status: 400,
            message: `Action "${targetAction}" is not reversible`,
        };
    }

    if (!beforeState || !afterState || !slug) {
        return {
            ok: false,
            status: 400,
            message: 'Audit log entry lacks complete before/after state snapshots and cannot be reverted',
        };
    }

    const cafeCheck = await sql`SELECT slug FROM cafes WHERE slug = ${slug} LIMIT 1`;
    if (cafeCheck.length === 0) {
        return { ok: false, status: 404, message: 'Target cafe no longer exists' };
    }

    const revertAuditId = crypto.randomUUID();
    const beforeJson = JSON.stringify(afterState);
    const afterJson = JSON.stringify(beforeState);
    let appliedRows: Record<string, unknown>[] = [];

    if (targetAction === 'platform_update_qr_quota') {
        const beforeBase = toNullableInt(beforeState.baseQrLimit);
        const beforeExtra = toNullableInt(beforeState.extraQrQuota);
        const afterBase = toNullableInt(afterState.baseQrLimit);
        const afterExtra = toNullableInt(afterState.extraQrQuota);

        if (
            beforeBase === null ||
            beforeBase < 1 ||
            beforeExtra === null ||
            beforeExtra < 0 ||
            afterBase === null ||
            afterExtra === null
        ) {
            return { ok: false, status: 400, message: 'Corrupt QR quota snapshot; cannot safely revert' };
        }

        try {
            appliedRows = await sql`
                WITH locked AS (
                    SELECT
                        slug,
                        COALESCE(base_qr_limit, 20)::int AS cur_base,
                        COALESCE(extra_qr_quota, 0)::int AS cur_extra
                    FROM cafes
                    WHERE slug = ${slug}
                    FOR UPDATE
                ),
                eligible AS (
                    SELECT locked.slug
                    FROM locked
                    WHERE NOT EXISTS (
                        SELECT 1 FROM platform_audit_logs r WHERE r.reverts_log_id = ${params.logId}
                    )
                      AND locked.cur_base = ${afterBase}
                      AND locked.cur_extra = ${afterExtra}
                ),
                restored AS (
                    UPDATE cafes c
                    SET
                        base_qr_limit = ${beforeBase},
                        extra_qr_quota = ${beforeExtra}
                    FROM eligible
                    WHERE c.slug = eligible.slug
                    RETURNING c.slug
                )
                INSERT INTO platform_audit_logs (
                    id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state, reverts_log_id
                )
                SELECT
                    ${revertAuditId},
                    ${params.admin.id},
                    ${params.admin.email},
                    'revert',
                    ${slug},
                    ${params.ip},
                    ${cleanReason},
                    ${beforeJson}::jsonb,
                    ${afterJson}::jsonb,
                    ${params.logId}
                FROM restored
                RETURNING id
            `;
        } catch (err: unknown) {
            const code = (err as { code?: string })?.code;
            if (code === '42703') {
                return {
                    ok: false,
                    status: 503,
                    message: 'QR quota revert requires database migration 015.',
                };
            }
            throw err;
        }
    } else if (targetAction === 'platform_update_cafe_metadata') {
        const beforeName = String(beforeState.name ?? '');
        const beforeLogoUrl = beforeState.logoUrl ? String(beforeState.logoUrl) : null;
        const beforeAddress = String(beforeState.address ?? '');
        const beforeOwnerEmail = String(beforeState.ownerEmail ?? '');
        const beforeVerifiedAtIso = toNullableIso(beforeState.ownerEmailVerifiedAt);
        const beforeOwnerPhone = String(beforeState.ownerPhone ?? '');

        const afterName = String(afterState.name ?? '');
        const afterLogoUrl = afterState.logoUrl ? String(afterState.logoUrl) : null;
        const afterAddress = String(afterState.address ?? '');
        const afterOwnerEmail = String(afterState.ownerEmail ?? '');
        const afterVerifiedAtIso = toNullableIso(afterState.ownerEmailVerifiedAt);
        const afterOwnerPhone = String(afterState.ownerPhone ?? '');
        const beforeNormalizedPhone = beforeOwnerPhone ? normalizePhoneDigits(beforeOwnerPhone) || null : null;

        if (!beforeName.trim() || !afterName.trim()) {
            return { ok: false, status: 400, message: 'Corrupt cafe metadata snapshot; cannot revert' };
        }

        try {
            appliedRows = await sql`
                WITH locked AS (
                    SELECT
                        slug,
                        COALESCE(name, slug) AS cur_name,
                        logo_url AS cur_logo_url,
                        COALESCE(address, '') AS cur_address,
                        COALESCE(owner_email, '') AS cur_owner_email,
                        owner_email_verified_at AS cur_verified_at,
                        COALESCE(owner_phone, '') AS cur_owner_phone
                    FROM cafes
                    WHERE slug = ${slug}
                    FOR UPDATE
                ),
                eligible AS (
                    SELECT locked.slug
                    FROM locked
                    WHERE NOT EXISTS (
                        SELECT 1 FROM platform_audit_logs r WHERE r.reverts_log_id = ${params.logId}
                    )
                      AND locked.cur_name = ${afterName}
                      AND locked.cur_logo_url IS NOT DISTINCT FROM ${afterLogoUrl}
                      AND locked.cur_address = ${afterAddress}
                      AND locked.cur_owner_email = ${afterOwnerEmail}
                      AND locked.cur_verified_at IS NOT DISTINCT FROM ${afterVerifiedAtIso}::timestamptz
                      AND locked.cur_owner_phone = ${afterOwnerPhone}
                ),
                restored AS (
                    UPDATE cafes c
                    SET
                        name = ${beforeName},
                        logo_url = ${beforeLogoUrl},
                        address = ${beforeAddress},
                        owner_email = ${beforeOwnerEmail || null},
                        owner_email_verified_at = ${beforeVerifiedAtIso}::timestamptz,
                        owner_phone = ${beforeOwnerPhone || null}
                    FROM eligible
                    WHERE c.slug = eligible.slug
                    RETURNING c.slug
                ),
                synced_owner AS (
                    UPDATE cafe_users cu
                    SET
                        email = ${beforeOwnerEmail || null},
                        email_verified_at = ${beforeVerifiedAtIso}::timestamptz,
                        phone = ${beforeOwnerPhone || null},
                        phone_normalized = ${beforeNormalizedPhone}
                    FROM restored
                    WHERE cu.cafe_id = restored.slug
                      AND cu.role = 'owner'
                    RETURNING cu.id
                )
                INSERT INTO platform_audit_logs (
                    id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state, reverts_log_id
                )
                SELECT
                    ${revertAuditId},
                    ${params.admin.id},
                    ${params.admin.email},
                    'revert',
                    ${slug},
                    ${params.ip},
                    ${cleanReason},
                    ${beforeJson}::jsonb,
                    ${afterJson}::jsonb,
                    ${params.logId}
                FROM restored
                RETURNING id
            `;
        } catch (err: unknown) {
            const code = (err as { code?: string })?.code;
            if (code === '23505') {
                return {
                    ok: false,
                    status: 409,
                    message: 'Cannot revert: restored owner email or phone now conflicts with another cafe',
                };
            }
            throw err;
        }
    } else {
        // platform_suspend_cafe | platform_reactivate_cafe | platform_change_plan | platform_extend_trial
        const hasAfterHadSub = Object.prototype.hasOwnProperty.call(afterState, 'hadSubscriptionRow');
        const afterHadSub = Boolean(afterState.hadSubscriptionRow);
        const afterPlanCode = String(afterState.planCode ?? '');
        const afterStatus = String(afterState.status ?? '');
        const hasAfterTrial = Object.prototype.hasOwnProperty.call(afterState, 'trialEndsAt');
        const afterTrialIso = toNullableIso(afterState.trialEndsAt);
        const hasAfterPeriodEnd = Object.prototype.hasOwnProperty.call(afterState, 'currentPeriodEnd');
        const afterPeriodEndIso = toNullableIso(afterState.currentPeriodEnd);
        const hasAfterGraceEnd = Object.prototype.hasOwnProperty.call(afterState, 'graceEndsAt');
        const afterGraceEndIso = toNullableIso(afterState.graceEndsAt);
        const hasAfterCancelAtEnd = Object.prototype.hasOwnProperty.call(afterState, 'cancelAtPeriodEnd');
        const afterCancelAtEnd = Boolean(afterState.cancelAtPeriodEnd);
        const hasAfterSuspendedByAdmin = Object.prototype.hasOwnProperty.call(afterState, 'suspendedByAdmin');
        const afterSuspendedByAdmin = Boolean(afterState.suspendedByAdmin);

        const beforeHadSub = beforeState.hadSubscriptionRow !== false;
        const beforePlanCode = String(beforeState.planCode ?? 'starter');
        const beforeStatus = String(beforeState.status ?? 'active');
        const hasBeforeTrial = Object.prototype.hasOwnProperty.call(beforeState, 'trialEndsAt');
        const beforeTrialIso = toNullableIso(beforeState.trialEndsAt);
        const hasBeforePeriodEnd = Object.prototype.hasOwnProperty.call(beforeState, 'currentPeriodEnd');
        const beforePeriodEndIso = toNullableIso(beforeState.currentPeriodEnd);
        const hasBeforeGraceEnd = Object.prototype.hasOwnProperty.call(beforeState, 'graceEndsAt');
        const beforeGraceEndIso = toNullableIso(beforeState.graceEndsAt);
        const hasBeforeCancelAtEnd = Object.prototype.hasOwnProperty.call(beforeState, 'cancelAtPeriodEnd');
        const beforeCancelAtEnd = Boolean(beforeState.cancelAtPeriodEnd);
        const hasBeforeSuspendedByAdmin = Object.prototype.hasOwnProperty.call(beforeState, 'suspendedByAdmin');
        const shouldUpdateSuspendedByAdmin =
            targetAction === 'platform_suspend_cafe' || targetAction === 'platform_reactivate_cafe';
        const targetSuspendedByAdmin =
            targetAction === 'platform_suspend_cafe'
                ? (hasBeforeSuspendedByAdmin ? Boolean(beforeState.suspendedByAdmin) : false)
                : targetAction === 'platform_reactivate_cafe'
                  ? (hasBeforeSuspendedByAdmin ? Boolean(beforeState.suspendedByAdmin) : beforeStatus === 'suspended')
                  : false;

        if (!afterPlanCode || !afterStatus || !beforePlanCode || !beforeStatus) {
            return { ok: false, status: 400, message: 'Corrupt subscription snapshot; cannot revert' };
        }

        if (!beforeHadSub) {
            // Restore legacy state (no row in subscriptions)
            try {
                appliedRows = await sql`
                    WITH locked AS (
                        SELECT
                            c.slug,
                            s.id AS sub_id,
                            COALESCE(s.plan_code, 'legacy') AS cur_plan_code,
                            COALESCE(s.status, 'active') AS cur_status,
                            s.trial_ends_at AS cur_trial_ends_at,
                            s.current_period_end AS cur_current_period_end,
                            s.grace_ends_at AS cur_grace_ends_at,
                            COALESCE(s.cancel_at_period_end, false) AS cur_cancel_at_period_end,
                            COALESCE(s.suspended_by_admin, false) AS cur_suspended_by_admin
                        FROM cafes c
                        LEFT JOIN subscriptions s ON s.cafe_slug = c.slug
                        WHERE c.slug = ${slug}
                        FOR UPDATE OF c
                    ),
                    eligible AS (
                        SELECT locked.slug
                        FROM locked
                        WHERE NOT EXISTS (
                            SELECT 1 FROM platform_audit_logs r WHERE r.reverts_log_id = ${params.logId}
                        )
                          AND (${hasAfterHadSub} = false OR (locked.sub_id IS NOT NULL) = ${afterHadSub})
                          AND locked.cur_plan_code = ${afterPlanCode}
                          AND locked.cur_status = ${afterStatus}
                          AND (${hasAfterTrial} = false OR locked.cur_trial_ends_at IS NOT DISTINCT FROM ${afterTrialIso}::timestamptz)
                          AND (${hasAfterPeriodEnd} = false OR locked.cur_current_period_end IS NOT DISTINCT FROM ${afterPeriodEndIso}::timestamptz)
                          AND (${hasAfterGraceEnd} = false OR locked.cur_grace_ends_at IS NOT DISTINCT FROM ${afterGraceEndIso}::timestamptz)
                          AND (${hasAfterCancelAtEnd} = false OR locked.cur_cancel_at_period_end = ${afterCancelAtEnd})
                          AND (${hasAfterSuspendedByAdmin} = false OR locked.cur_suspended_by_admin = ${afterSuspendedByAdmin})
                    ),
                    restored AS (
                        DELETE FROM subscriptions s
                        WHERE s.cafe_slug = ${slug}
                          AND EXISTS (SELECT 1 FROM eligible)
                        RETURNING s.cafe_slug
                    )
                    INSERT INTO platform_audit_logs (
                        id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state, reverts_log_id
                    )
                    SELECT
                        ${revertAuditId},
                        ${params.admin.id},
                        ${params.admin.email},
                        'revert',
                        ${slug},
                        ${params.ip},
                        ${cleanReason},
                        ${beforeJson}::jsonb,
                        ${afterJson}::jsonb,
                        ${params.logId}
                    FROM restored
                    RETURNING id
                `;
            } catch (err: unknown) {
                if ((err as { code?: string })?.code !== '42703') throw err;
                appliedRows = await sql`
                    WITH locked AS (
                        SELECT
                            c.slug,
                            s.id AS sub_id,
                            COALESCE(s.plan_code, 'legacy') AS cur_plan_code,
                            COALESCE(s.status, 'active') AS cur_status,
                            s.trial_ends_at AS cur_trial_ends_at,
                            s.current_period_end AS cur_current_period_end,
                            s.grace_ends_at AS cur_grace_ends_at,
                            COALESCE(s.cancel_at_period_end, false) AS cur_cancel_at_period_end
                        FROM cafes c
                        LEFT JOIN subscriptions s ON s.cafe_slug = c.slug
                        WHERE c.slug = ${slug}
                        FOR UPDATE OF c
                    ),
                    eligible AS (
                        SELECT locked.slug
                        FROM locked
                        WHERE NOT EXISTS (
                            SELECT 1 FROM platform_audit_logs r WHERE r.reverts_log_id = ${params.logId}
                        )
                          AND (${hasAfterHadSub} = false OR (locked.sub_id IS NOT NULL) = ${afterHadSub})
                          AND locked.cur_plan_code = ${afterPlanCode}
                          AND locked.cur_status = ${afterStatus}
                          AND (${hasAfterTrial} = false OR locked.cur_trial_ends_at IS NOT DISTINCT FROM ${afterTrialIso}::timestamptz)
                          AND (${hasAfterPeriodEnd} = false OR locked.cur_current_period_end IS NOT DISTINCT FROM ${afterPeriodEndIso}::timestamptz)
                          AND (${hasAfterGraceEnd} = false OR locked.cur_grace_ends_at IS NOT DISTINCT FROM ${afterGraceEndIso}::timestamptz)
                          AND (${hasAfterCancelAtEnd} = false OR locked.cur_cancel_at_period_end = ${afterCancelAtEnd})
                    ),
                    restored AS (
                        DELETE FROM subscriptions s
                        WHERE s.cafe_slug = ${slug}
                          AND EXISTS (SELECT 1 FROM eligible)
                        RETURNING s.cafe_slug
                    )
                    INSERT INTO platform_audit_logs (
                        id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state, reverts_log_id
                    )
                    SELECT
                        ${revertAuditId},
                        ${params.admin.id},
                        ${params.admin.email},
                        'revert',
                        ${slug},
                        ${params.ip},
                        ${cleanReason},
                        ${beforeJson}::jsonb,
                        ${afterJson}::jsonb,
                        ${params.logId}
                    FROM restored
                    RETURNING id
                `;
            }
        } else {
            const newSubId = crypto.randomUUID();
            try {
                appliedRows = await sql`
                    WITH locked AS (
                        SELECT
                            c.slug,
                            s.id AS sub_id,
                            COALESCE(s.plan_code, 'legacy') AS cur_plan_code,
                            COALESCE(s.status, 'active') AS cur_status,
                            s.trial_ends_at AS cur_trial_ends_at,
                            s.current_period_end AS cur_current_period_end,
                            s.grace_ends_at AS cur_grace_ends_at,
                            COALESCE(s.cancel_at_period_end, false) AS cur_cancel_at_period_end,
                            COALESCE(s.suspended_by_admin, false) AS cur_suspended_by_admin
                        FROM cafes c
                        LEFT JOIN subscriptions s ON s.cafe_slug = c.slug
                        WHERE c.slug = ${slug}
                        FOR UPDATE OF c
                    ),
                    eligible AS (
                        SELECT locked.slug
                        FROM locked
                        WHERE NOT EXISTS (
                            SELECT 1 FROM platform_audit_logs r WHERE r.reverts_log_id = ${params.logId}
                        )
                          AND (${hasAfterHadSub} = false OR (locked.sub_id IS NOT NULL) = ${afterHadSub})
                          AND locked.cur_plan_code = ${afterPlanCode}
                          AND locked.cur_status = ${afterStatus}
                          AND (${hasAfterTrial} = false OR locked.cur_trial_ends_at IS NOT DISTINCT FROM ${afterTrialIso}::timestamptz)
                          AND (${hasAfterPeriodEnd} = false OR locked.cur_current_period_end IS NOT DISTINCT FROM ${afterPeriodEndIso}::timestamptz)
                          AND (${hasAfterGraceEnd} = false OR locked.cur_grace_ends_at IS NOT DISTINCT FROM ${afterGraceEndIso}::timestamptz)
                          AND (${hasAfterCancelAtEnd} = false OR locked.cur_cancel_at_period_end = ${afterCancelAtEnd})
                          AND (${hasAfterSuspendedByAdmin} = false OR locked.cur_suspended_by_admin = ${afterSuspendedByAdmin})
                    ),
                    restored AS (
                        INSERT INTO subscriptions (
                            id, cafe_slug, plan_code, status,
                            trial_ends_at, current_period_end, grace_ends_at, cancel_at_period_end,
                            suspended_by_admin, updated_at
                        )
                        SELECT
                            ${newSubId},
                            eligible.slug,
                            ${beforePlanCode},
                            ${beforeStatus},
                            ${hasBeforeTrial ? beforeTrialIso : null}::timestamptz,
                            ${hasBeforePeriodEnd ? beforePeriodEndIso : null}::timestamptz,
                            ${hasBeforeGraceEnd ? beforeGraceEndIso : null}::timestamptz,
                            ${hasBeforeCancelAtEnd ? beforeCancelAtEnd : false},
                            ${shouldUpdateSuspendedByAdmin ? targetSuspendedByAdmin : false},
                            NOW()
                        FROM eligible
                        ON CONFLICT (cafe_slug) DO UPDATE SET
                            plan_code = ${beforePlanCode},
                            status = ${beforeStatus},
                            trial_ends_at = CASE WHEN ${hasBeforeTrial} THEN ${beforeTrialIso}::timestamptz ELSE subscriptions.trial_ends_at END,
                            current_period_end = CASE WHEN ${hasBeforePeriodEnd} THEN ${beforePeriodEndIso}::timestamptz ELSE subscriptions.current_period_end END,
                            grace_ends_at = CASE WHEN ${hasBeforeGraceEnd} THEN ${beforeGraceEndIso}::timestamptz ELSE subscriptions.grace_ends_at END,
                            cancel_at_period_end = CASE WHEN ${hasBeforeCancelAtEnd} THEN ${beforeCancelAtEnd} ELSE subscriptions.cancel_at_period_end END,
                            suspended_by_admin = CASE WHEN ${shouldUpdateSuspendedByAdmin} THEN ${targetSuspendedByAdmin} ELSE subscriptions.suspended_by_admin END,
                            updated_at = NOW()
                        RETURNING cafe_slug
                    )
                    INSERT INTO platform_audit_logs (
                        id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state, reverts_log_id
                    )
                    SELECT
                        ${revertAuditId},
                        ${params.admin.id},
                        ${params.admin.email},
                        'revert',
                        ${slug},
                        ${params.ip},
                        ${cleanReason},
                        ${beforeJson}::jsonb,
                        ${afterJson}::jsonb,
                        ${params.logId}
                    FROM restored
                    RETURNING id
                `;
            } catch (err: unknown) {
                if ((err as { code?: string })?.code !== '42703') throw err;
                appliedRows = await sql`
                    WITH locked AS (
                        SELECT
                            c.slug,
                            s.id AS sub_id,
                            COALESCE(s.plan_code, 'legacy') AS cur_plan_code,
                            COALESCE(s.status, 'active') AS cur_status,
                            s.trial_ends_at AS cur_trial_ends_at,
                            s.current_period_end AS cur_current_period_end,
                            s.grace_ends_at AS cur_grace_ends_at,
                            COALESCE(s.cancel_at_period_end, false) AS cur_cancel_at_period_end
                        FROM cafes c
                        LEFT JOIN subscriptions s ON s.cafe_slug = c.slug
                        WHERE c.slug = ${slug}
                        FOR UPDATE OF c
                    ),
                    eligible AS (
                        SELECT locked.slug
                        FROM locked
                        WHERE NOT EXISTS (
                            SELECT 1 FROM platform_audit_logs r WHERE r.reverts_log_id = ${params.logId}
                        )
                          AND (${hasAfterHadSub} = false OR (locked.sub_id IS NOT NULL) = ${afterHadSub})
                          AND locked.cur_plan_code = ${afterPlanCode}
                          AND locked.cur_status = ${afterStatus}
                          AND (${hasAfterTrial} = false OR locked.cur_trial_ends_at IS NOT DISTINCT FROM ${afterTrialIso}::timestamptz)
                          AND (${hasAfterPeriodEnd} = false OR locked.cur_current_period_end IS NOT DISTINCT FROM ${afterPeriodEndIso}::timestamptz)
                          AND (${hasAfterGraceEnd} = false OR locked.cur_grace_ends_at IS NOT DISTINCT FROM ${afterGraceEndIso}::timestamptz)
                          AND (${hasAfterCancelAtEnd} = false OR locked.cur_cancel_at_period_end = ${afterCancelAtEnd})
                    ),
                    restored AS (
                        INSERT INTO subscriptions (
                            id, cafe_slug, plan_code, status,
                            trial_ends_at, current_period_end, grace_ends_at, cancel_at_period_end, updated_at
                        )
                        SELECT
                            ${newSubId},
                            eligible.slug,
                            ${beforePlanCode},
                            ${beforeStatus},
                            ${hasBeforeTrial ? beforeTrialIso : null}::timestamptz,
                            ${hasBeforePeriodEnd ? beforePeriodEndIso : null}::timestamptz,
                            ${hasBeforeGraceEnd ? beforeGraceEndIso : null}::timestamptz,
                            ${hasBeforeCancelAtEnd ? beforeCancelAtEnd : false},
                            NOW()
                        FROM eligible
                        ON CONFLICT (cafe_slug) DO UPDATE SET
                            plan_code = ${beforePlanCode},
                            status = ${beforeStatus},
                            trial_ends_at = CASE WHEN ${hasBeforeTrial} THEN ${beforeTrialIso}::timestamptz ELSE subscriptions.trial_ends_at END,
                            current_period_end = CASE WHEN ${hasBeforePeriodEnd} THEN ${beforePeriodEndIso}::timestamptz ELSE subscriptions.current_period_end END,
                            grace_ends_at = CASE WHEN ${hasBeforeGraceEnd} THEN ${beforeGraceEndIso}::timestamptz ELSE subscriptions.grace_ends_at END,
                            cancel_at_period_end = CASE WHEN ${hasBeforeCancelAtEnd} THEN ${beforeCancelAtEnd} ELSE subscriptions.cancel_at_period_end END,
                            updated_at = NOW()
                        RETURNING cafe_slug
                    )
                    INSERT INTO platform_audit_logs (
                        id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state, reverts_log_id
                    )
                    SELECT
                        ${revertAuditId},
                        ${params.admin.id},
                        ${params.admin.email},
                        'revert',
                        ${slug},
                        ${params.ip},
                        ${cleanReason},
                        ${beforeJson}::jsonb,
                        ${afterJson}::jsonb,
                        ${params.logId}
                    FROM restored
                    RETURNING id
                `;
            }
        }
    }

    if (!appliedRows || appliedRows.length === 0) {
        const recheckRevert = await sql`
            SELECT id FROM platform_audit_logs WHERE reverts_log_id = ${params.logId} LIMIT 1
        `;
        if (recheckRevert.length > 0) {
            return { ok: false, status: 409, message: 'This audit log entry has already been reverted' };
        }
        return {
            ok: false,
            status: 409,
            message: 'Cannot revert: newer changes have modified this cafe since the selected action',
        };
    }

    return {
        ok: true,
        status: 200,
        message: 'Change reverted successfully.',
        revertLogId: String(appliedRows[0].id),
        targetLogId: String(target.id),
        targetCafeSlug: slug,
        beforeState: afterState,
        afterState: beforeState,
    };
}
