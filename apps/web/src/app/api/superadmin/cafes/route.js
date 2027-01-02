import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import { recordCafeAudit } from '@/lib/auditLog';
import { generateRandomTempPassword, generateUniqueCafeSlug, normalizePhoneDigits } from '@/lib/cafeProvisioning';
import { MAX_CAFE_NAME_LENGTH, sanitizeCafeName } from '@/lib/cafeValidation';
import { isEmailDeliveryConfigured, sendAndLogEmail } from '@/lib/emailProvider';
import { recordPlatformAudit, requirePlatformAdmin } from '@/lib/platformAuth';
import { getClientIp } from '@/lib/rateLimit';
import { verifySameOrigin } from '@/lib/serverAuth';
import { resolveTrustedFrontendOrigin } from '@/lib/trustedOrigin';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const BCRYPT_COST = 12;
const ONBOARDING_TEMP_PASSWORD_HOURS = 72;

const AddCafeSchema = z.object({
    cafeName: z.string().trim().min(2, 'Cafe name must be at least 2 characters').max(MAX_CAFE_NAME_LENGTH),
    ownerName: z.string().trim().min(1, 'Owner name is required').max(60),
    email: z.string().trim().email('Valid owner email is required').max(160),
    phone: z
        .string()
        .trim()
        .min(7, 'Valid phone number is required')
        .max(24)
        .refine((v) => /^[0-9+\-\s()]{7,20}$/.test(v), 'Enter a valid phone number'),
    planCode: z.string().trim().min(1).max(40).default('starter'),
    billingMode: z.enum(['trial', 'active']).default('trial'),
    trialDays: z.number().int().min(1).max(90).default(14),
});

export async function GET(request) {
    try {
        const auth = await requirePlatformAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const { searchParams } = new URL(request.url);
        const query = String(searchParams.get('q') || '').trim().toLowerCase();
        const statusFilter = String(searchParams.get('status') || '').trim().toLowerCase();
        const rawPage = Number(searchParams.get('page') || 1);
        const rawPageSize = Number(searchParams.get('pageSize') || 50);
        const pageSize = Number.isFinite(rawPageSize) ? Math.min(Math.max(Math.floor(rawPageSize), 10), 100) : 50;
        const page = Number.isFinite(rawPage) ? Math.max(Math.floor(rawPage), 1) : 1;
        const offset = (page - 1) * pageSize;

        await ensureSchema();
        const sql = getSql();

        const likePattern = `%${query}%`;
        const hasQuery = query.length > 0;
        const hasStatus = Boolean(statusFilter && statusFilter !== 'all');

        const [countRows, rows] = await Promise.all([
            sql`
                SELECT COUNT(*)::int AS total
                FROM cafes c
                LEFT JOIN subscriptions s ON s.cafe_slug = c.slug
                WHERE (${hasQuery} = false OR (
                    LOWER(c.slug) LIKE ${likePattern}
                    OR LOWER(c.name) LIKE ${likePattern}
                    OR EXISTS (
                        SELECT 1 FROM cafe_users u
                        WHERE u.cafe_id = c.slug AND u.role = 'owner'
                          AND LOWER(COALESCE(u.email, '')) LIKE ${likePattern}
                    )
                ))
                  AND (${hasStatus} = false OR COALESCE(s.status, 'active') = ${statusFilter})
            `,
            sql`
                SELECT
                    c.slug,
                    c.name,
                    c.created_at,
                    COALESCE(s.plan_code, 'legacy') AS plan_code,
                    COALESCE(s.status, 'active') AS subscription_status,
                    s.trial_ends_at,
                    s.current_period_end,
                    s.grace_ends_at,
                    (
                        SELECT u.email
                        FROM cafe_users u
                        WHERE u.cafe_id = c.slug AND u.role = 'owner'
                        LIMIT 1
                    ) AS owner_email,
                    (
                        SELECT MAX(u.last_login_at)
                        FROM cafe_users u
                        WHERE u.cafe_id = c.slug
                    ) AS last_login_at,
                    (
                        SELECT COUNT(*)::int
                        FROM orders o
                        WHERE o.cafe_id = c.slug
                    ) AS order_count
                FROM cafes c
                LEFT JOIN subscriptions s ON s.cafe_slug = c.slug
                WHERE (${hasQuery} = false OR (
                    LOWER(c.slug) LIKE ${likePattern}
                    OR LOWER(c.name) LIKE ${likePattern}
                    OR EXISTS (
                        SELECT 1 FROM cafe_users u
                        WHERE u.cafe_id = c.slug AND u.role = 'owner'
                          AND LOWER(COALESCE(u.email, '')) LIKE ${likePattern}
                    )
                ))
                  AND (${hasStatus} = false OR COALESCE(s.status, 'active') = ${statusFilter})
                ORDER BY c.created_at DESC, c.slug ASC
                LIMIT ${pageSize}
                OFFSET ${offset}
            `,
        ]);

        const totalCount = Number(countRows[0]?.total || 0);
        const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

        const cafes = rows.map((r) => ({
            slug: String(r.slug),
            name: String(r.name || r.slug),
            ownerEmail: r.owner_email ? String(r.owner_email) : null,
            createdAt: r.created_at,
            planCode: String(r.plan_code || 'legacy'),
            subscriptionStatus: String(r.subscription_status || 'active'),
            trialEndsAt: r.trial_ends_at || null,
            currentPeriodEnd: r.current_period_end || null,
            graceEndsAt: r.grace_ends_at || null,
            lastLoginAt: r.last_login_at || null,
            orderCount: Number(r.order_count || 0),
        }));

        return NextResponse.json(
            {
                cafes,
                totalCount,
                page,
                pageSize,
                totalPages,
            },
            { headers: { 'Cache-Control': 'private, no-store' } }
        );
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/cafes', message: 'Platform list cafes error' });
        return NextResponse.json({ message: 'Failed to load cafes' }, { status: 500 });
    }
}

export async function POST(request) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requirePlatformAdmin(request, { allowedRoles: ['super_admin'] });
        if (auth.errorResponse) return auth.errorResponse;

        const body = await request.json().catch(() => ({}));
        const parsed = AddCafeSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { message: parsed.error?.issues?.[0]?.message || 'Invalid cafe details' },
                { status: 400 }
            );
        }

        const cleanCafeName = sanitizeCafeName(parsed.data.cafeName);
        const cleanOwnerName = sanitizeCafeName(parsed.data.ownerName);
        const cleanEmail = parsed.data.email.toLowerCase();
        const cleanPhone = parsed.data.phone;
        const normalizedPhone = normalizePhoneDigits(cleanPhone);

        if (!cleanCafeName || !cleanOwnerName || normalizedPhone.length < 7) {
            return NextResponse.json(
                { message: 'Valid cafe name, owner name, email, and phone number are required' },
                { status: 400 }
            );
        }

        await ensureSchema();
        const sql = getSql();
        const ip = getClientIp(request);

        const planRows = await sql`
            SELECT code, name
            FROM plans
            WHERE code = ${parsed.data.planCode} AND is_active = true
            LIMIT 1
        `.catch(() => []);
        if (planRows.length === 0 && parsed.data.planCode !== 'legacy') {
            return NextResponse.json({ message: 'Selected plan not found or inactive' }, { status: 400 });
        }

        const dupUserRows = await sql`
            SELECT id
            FROM cafe_users
            WHERE LOWER(COALESCE(email, '')) = ${cleanEmail}
               OR (phone_normalized <> '' AND phone_normalized = ${normalizedPhone})
            LIMIT 1
        `.catch(() => []);
        if (dupUserRows.length > 0) {
            return NextResponse.json(
                { message: 'An owner account with this email or phone already exists' },
                { status: 409 }
            );
        }

        const cafeSlug = await generateUniqueCafeSlug(sql, cleanCafeName);
        const temporaryPassword = generateRandomTempPassword(cafeSlug, cleanCafeName);
        const passwordHash = await bcrypt.hash(temporaryPassword, BCRYPT_COST);
        const cafeId = crypto.randomUUID();
        const ownerUserId = `owner-${cafeSlug}`;
        const isTrial = parsed.data.billingMode === 'trial' && parsed.data.planCode !== 'legacy';
        const subStatus = isTrial ? 'trialing' : 'active';
        const trialDays = isTrial ? parsed.data.trialDays : 0;

        try {
            await sql.transaction((tx) => [
                tx`
                    INSERT INTO cafes (
                        id, slug, name, password, theme, token_version, owner_email, owner_phone, owner_email_verified_at, order_code_enabled
                    )
                    VALUES (
                        ${cafeId}, ${cafeSlug}, ${cleanCafeName}, ${passwordHash}, 'japandi', 1, ${cleanEmail}, ${cleanPhone}, NOW(), true
                    )
                `,
                tx`
                    INSERT INTO cafe_users (
                        id, cafe_id, name, username, email, phone, phone_normalized,
                        email_verified_at, email_verification_required, password_hash,
                        role, is_active, must_change_password, temp_password_expires_at, token_version
                    )
                    VALUES (
                        ${ownerUserId}, ${cafeSlug}, ${cleanOwnerName}, 'owner', ${cleanEmail}, ${cleanPhone}, ${normalizedPhone},
                        NOW(), false, ${passwordHash},
                        'owner', true, true, NOW() + (${ONBOARDING_TEMP_PASSWORD_HOURS} * INTERVAL '1 hour'), 1
                    )
                `,
                tx`
                    INSERT INTO subscriptions (
                        id, cafe_slug, plan_code, status, trial_ends_at
                    )
                    VALUES (
                        ${crypto.randomUUID()},
                        ${cafeSlug},
                        ${parsed.data.planCode},
                        ${subStatus},
                        CASE WHEN ${isTrial} THEN NOW() + (${trialDays} * INTERVAL '1 day') ELSE NULL END
                    )
                `,
                tx`
                    INSERT INTO platform_audit_logs (
                        id, admin_id, admin_email, action, target_cafe_slug, ip, details
                    )
                    VALUES (
                        ${crypto.randomUUID()},
                        ${auth.admin.id},
                        ${auth.admin.email},
                        'platform_create_cafe',
                        ${cafeSlug},
                        ${ip},
                        ${`plan=${parsed.data.planCode};status=${subStatus};tempPwHours=${ONBOARDING_TEMP_PASSWORD_HOURS}`}
                    )
                `,
                tx`
                    INSERT INTO cafe_audit_logs (
                        id, cafe_slug, actor_user_id, actor_name, actor_role, action, target_type, target_id, ip, details
                    )
                    VALUES (
                        ${crypto.randomUUID()},
                        ${cafeSlug},
                        ${auth.admin.id},
                        ${auth.admin.email},
                        'platform_admin',
                        'cafe_created_by_superadmin',
                        'cafe',
                        ${cafeSlug},
                        ${ip},
                        ${`plan=${parsed.data.planCode};status=${subStatus}`}
                    )
                `,
            ]);
        } catch (txErr) {
            if (txErr?.code === '42703') {
                return NextResponse.json(
                    { message: 'Super-admin onboarding requires database migration 010. Run npm run migrate first.' },
                    { status: 503 }
                );
            }
            if (txErr?.code === '23505') {
                return NextResponse.json({ message: 'Duplicate cafe slug, email, or phone conflict' }, { status: 409 });
            }
            throw txErr;
        }

        let welcomeEmailSent = false;
        if (isEmailDeliveryConfigured()) {
            const loginUrl = `${resolveTrustedFrontendOrigin(request)}/login`;
            const mailRes = await sendAndLogEmail(sql, {
                to: cleanEmail,
                cafeSlug,
                template: 'superadmin_cafe_welcome',
                subject: `Your CafeChaska workspace (${cafeSlug}) is ready`,
                text: `Hello ${cleanOwnerName}, your CafeChaska cafe "${cleanCafeName}" (${cafeSlug}) has been created. Sign in at ${loginUrl} with Cafe ID ${cafeSlug} using the one-time temporary password shared by our onboarding team.`,
                html: `<p>Hello <strong>${cleanOwnerName}</strong>,</p><p>Your CafeChaska workspace for <strong>${cleanCafeName}</strong> is ready.</p><p><strong>Cafe ID:</strong> ${cafeSlug}<br/><strong>Login:</strong> <a href="${loginUrl}">${loginUrl}</a></p><p>Use the one-time temporary password provided by our onboarding team to sign in and set your permanent password.</p>`,
            }).catch(() => ({ ok: false }));
            welcomeEmailSent = Boolean(mailRes?.ok);
        }

        // Best-effort secondary cafe audit check is already inside transaction; record helper fallback not needed
        void recordCafeAudit;

        return NextResponse.json(
            {
                cafe: {
                    slug: cafeSlug,
                    name: cleanCafeName,
                    ownerEmail: cleanEmail,
                    planCode: parsed.data.planCode,
                    subscriptionStatus: subStatus,
                    orderCount: 0,
                },
                temporaryPassword,
                expiresInHours: ONBOARDING_TEMP_PASSWORD_HOURS,
                welcomeEmailSent,
                message: `Cafe "${cleanCafeName}" created (${cafeSlug}). Copy the one-time temporary password now — it will not be shown again.`,
            },
            { status: 201, headers: { 'Cache-Control': 'private, no-store' } }
        );
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/cafes', message: 'Platform create cafe error' });
        return NextResponse.json({ message: 'Failed to create cafe' }, { status: 500 });
    }
}
