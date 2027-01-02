import { NextResponse } from 'next/server';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import { normalizePhoneDigits } from '@/lib/cafeProvisioning';
import { validateCafeAddress, validateCafeLogoUrl, validateCafeName } from '@/lib/cafeValidation';
import { requirePlatformAdmin, writePlatformAuditLogTx } from '@/lib/platformAuth';
import { getCafeQrQuota } from '@/lib/qrQuota';
import { getClientIp } from '@/lib/rateLimit';
import { verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const MetadataPatchSchema = z.object({
    name: z.string().trim().min(1).max(60).optional(),
    logoUrl: z.string().nullable().optional(),
    address: z.string().max(200).optional(),
    ownerEmail: z.string().trim().email().max(160).or(z.literal('')).optional(),
    ownerPhone: z.string().trim().max(24).optional(),
    reason: z.string().trim().min(3, 'Audit reason is required (min 3 characters)').max(200),
});

async function loadCafeCoreRow(sql, slug) {
    try {
        const rows = await sql`
            SELECT
                c.slug,
                c.name,
                c.logo_url,
                COALESCE(c.address, '') AS address,
                COALESCE(c.owner_email, '') AS owner_email,
                c.owner_email_verified_at,
                COALESCE(c.owner_phone, '') AS owner_phone,
                c.created_at,
                COALESCE(s.plan_code, 'legacy') AS plan_code,
                COALESCE(p.name, 'Legacy Plan') AS plan_name,
                COALESCE(s.status, 'active') AS subscription_status,
                s.trial_ends_at,
                s.current_period_end,
                s.grace_ends_at,
                s.cancel_at_period_end
            FROM cafes c
            LEFT JOIN subscriptions s ON s.cafe_slug = c.slug
            LEFT JOIN plans p ON p.code = COALESCE(s.plan_code, 'legacy')
            WHERE c.slug = ${slug}
            LIMIT 1
        `;
        return rows[0] || null;
    } catch (err) {
        if (err?.code !== '42703') throw err;
        const rows = await sql`
            SELECT
                c.slug,
                c.name,
                c.logo_url,
                '' AS address,
                '' AS owner_email,
                NULL AS owner_email_verified_at,
                '' AS owner_phone,
                c.created_at,
                COALESCE(s.plan_code, 'legacy') AS plan_code,
                COALESCE(p.name, 'Legacy Plan') AS plan_name,
                COALESCE(s.status, 'active') AS subscription_status,
                s.trial_ends_at,
                s.current_period_end,
                s.grace_ends_at,
                s.cancel_at_period_end
            FROM cafes c
            LEFT JOIN subscriptions s ON s.cafe_slug = c.slug
            LEFT JOIN plans p ON p.code = COALESCE(s.plan_code, 'legacy')
            WHERE c.slug = ${slug}
            LIMIT 1
        `;
        return rows[0] || null;
    }
}

export async function GET(request, context) {
    try {
        const auth = await requirePlatformAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const { slug } = await context.params;
        await ensureSchema();
        const sql = getSql();

        const c = await loadCafeCoreRow(sql, slug);
        if (!c) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }

        const [
            quota,
            tableCountRows,
            userCountRows,
            orderMetricsRows,
            planRows,
            cafeAuditRows,
            platformAuditRows,
        ] = await Promise.all([
            getCafeQrQuota(sql, slug),
            sql`SELECT COUNT(*)::int AS cnt FROM cafe_tables WHERE cafe_id = ${slug}`,
            sql`
                SELECT
                    COUNT(*)::int AS total_users,
                    COUNT(*) FILTER (WHERE is_active = true)::int AS active_users,
                    MAX(last_login_at) AS last_login_at
                FROM cafe_users
                WHERE cafe_id = ${slug}
            `.catch(() => [{ total_users: 0, active_users: 0, last_login_at: null }]),
            sql`
                SELECT
                    COUNT(*)::int AS total_orders,
                    COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN total_amount ELSE 0 END), 0)::numeric AS paid_revenue_inr,
                    COUNT(*) FILTER (
                        WHERE (created_at AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                    )::int AS orders_today_ist,
                    MAX(created_at) AS last_order_at
                FROM orders
                WHERE cafe_id = ${slug}
            `,
            sql`SELECT code, name, price_inr_monthly, is_active FROM plans WHERE is_active = true ORDER BY price_inr_monthly ASC`,
            sql`
                SELECT id, actor_name, actor_role, action, target_type, target_id, details, created_at
                FROM cafe_audit_logs
                WHERE cafe_slug = ${slug}
                ORDER BY created_at DESC
                LIMIT 50
            `.catch(() => []),
            sql`
                SELECT id, admin_email, action, details, created_at
                FROM platform_audit_logs
                WHERE target_cafe_slug = ${slug}
                ORDER BY created_at DESC
                LIMIT 50
            `,
        ]);

        const tableCount = Number(tableCountRows[0]?.cnt || 0);
        const activeUserCount = Number(userCountRows[0]?.active_users || 0);
        const totalUserCount = Number(userCountRows[0]?.total_users || 0);
        const lastLoginAt = userCountRows[0]?.last_login_at || null;
        const m = orderMetricsRows[0] || {};

        return NextResponse.json({
            cafe: {
                slug: String(c.slug),
                name: String(c.name || c.slug),
                logoUrl: c.logo_url || null,
                address: String(c.address || ''),
                ownerEmail: String(c.owner_email || ''),
                ownerEmailVerified: Boolean(c.owner_email_verified_at),
                ownerPhone: String(c.owner_phone || ''),
                createdAt: c.created_at,
                planCode: String(c.plan_code || 'legacy'),
                planName: String(c.plan_name || c.plan_code || 'Legacy Plan'),
                subscriptionStatus: String(c.subscription_status || 'active'),
                trialEndsAt: c.trial_ends_at || null,
                currentPeriodEnd: c.current_period_end || null,
                graceEndsAt: c.grace_ends_at || null,
                cancelAtPeriodEnd: Boolean(c.cancel_at_period_end),
                lastLoginAt,
                orderCount: Number(m.total_orders || 0),
                activeUserCount,
                staffCount: totalUserCount,
                tableCount,
                baseQrLimit: quota.baseQrLimit,
                extraQrQuota: quota.extraQrQuota,
                effectiveQrLimit: quota.effectiveQrLimit,
                quotaSchemaReady: quota.quotaSchemaReady,
            },
            metrics: {
                totalOrders: Number(m.total_orders || 0),
                paidRevenueInr: Number(m.paid_revenue_inr || 0),
                ordersTodayIst: Number(m.orders_today_ist || 0),
                lastOrderAt: m.last_order_at || null,
            },
            plans: planRows.map((p) => ({
                code: String(p.code),
                name: String(p.name),
                priceInrMonthly: Number(p.price_inr_monthly || 0),
            })),
            cafeAuditLogs: cafeAuditRows.map((a) => ({
                id: a.id,
                actorName: a.actor_name,
                actorRole: a.actor_role,
                action: a.action,
                targetType: a.target_type,
                targetId: a.target_id,
                details: a.details,
                createdAt: a.created_at,
            })),
            platformAuditLogs: platformAuditRows.map((a) => ({
                id: a.id,
                adminEmail: a.admin_email,
                action: a.action,
                details: a.details,
                createdAt: a.created_at,
            })),
        }, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/cafes/[slug]', message: 'Platform get cafe detail error' });
        return NextResponse.json({ message: 'Failed to load cafe details' }, { status: 500 });
    }
}

export async function PATCH(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requirePlatformAdmin(request, { allowedRoles: ['super_admin'] });
        if (auth.errorResponse) return auth.errorResponse;

        const { slug } = await context.params;
        const body = await request.json().catch(() => ({}));

        if (
            (body.slug !== undefined && String(body.slug) !== slug) ||
            (body.cafeId !== undefined && String(body.cafeId) !== slug)
        ) {
            return NextResponse.json({ message: 'Cafe slug / ID cannot be modified' }, { status: 400 });
        }

        const parsed = MetadataPatchSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { message: parsed.error.issues[0]?.message || 'Invalid cafe metadata payload' },
                { status: 400 }
            );
        }

        const input = parsed.data;
        const updates = {};

        if (input.name !== undefined) {
            const nameCheck = validateCafeName(input.name);
            if (!nameCheck.valid) {
                return NextResponse.json({ message: nameCheck.error }, { status: 400 });
            }
            updates.name = nameCheck.name;
        }
        if (Object.prototype.hasOwnProperty.call(body, 'logoUrl')) {
            const logoCheck = validateCafeLogoUrl(input.logoUrl);
            if (!logoCheck.valid) {
                return NextResponse.json({ message: logoCheck.error }, { status: 400 });
            }
            updates.logoUrl = logoCheck.logoUrl;
        }
        if (input.address !== undefined) {
            const addrCheck = validateCafeAddress(input.address);
            if (!addrCheck.valid) {
                return NextResponse.json({ message: addrCheck.error }, { status: 400 });
            }
            updates.address = addrCheck.address;
        }
        if (input.ownerEmail !== undefined) {
            updates.ownerEmail = input.ownerEmail.trim().toLowerCase();
        }
        if (input.ownerPhone !== undefined) {
            const trimmedPhone = input.ownerPhone.trim();
            if (trimmedPhone) {
                const digits = normalizePhoneDigits(trimmedPhone);
                if (digits.length < 10 || digits.length > 15) {
                    return NextResponse.json({ message: 'Owner phone must be 10-15 digits' }, { status: 400 });
                }
                updates.ownerPhone = trimmedPhone;
            } else {
                updates.ownerPhone = '';
            }
        }

        if (Object.keys(updates).length === 0) {
            return NextResponse.json({ message: 'Provide at least one cafe field to update' }, { status: 400 });
        }

        const cleanReason = input.reason.replace(/[<>]/g, '').trim();
        const ip = getClientIp(request);
        await ensureSchema();
        const sql = getSql();

        const current = await loadCafeCoreRow(sql, slug);
        if (!current) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }

        const beforeState = {
            name: String(current.name || current.slug),
            logoUrl: current.logo_url || null,
            address: String(current.address || ''),
            ownerEmail: String(current.owner_email || ''),
            ownerEmailVerifiedAt: current.owner_email_verified_at || null,
            ownerPhone: String(current.owner_phone || ''),
        };

        const nextName = updates.name !== undefined ? updates.name : beforeState.name;
        const nextLogoUrl = Object.prototype.hasOwnProperty.call(updates, 'logoUrl') ? updates.logoUrl : beforeState.logoUrl;
        const nextAddress = updates.address !== undefined ? updates.address : beforeState.address;
        const nextOwnerEmail = updates.ownerEmail !== undefined ? updates.ownerEmail : beforeState.ownerEmail;
        const ownerEmailChanged = updates.ownerEmail !== undefined && nextOwnerEmail !== beforeState.ownerEmail;
        const nextOwnerPhone = updates.ownerPhone !== undefined ? updates.ownerPhone : beforeState.ownerPhone;
        const nextNormalizedOwnerPhone = nextOwnerPhone ? normalizePhoneDigits(nextOwnerPhone) || null : null;

        const afterState = {
            name: nextName,
            logoUrl: nextLogoUrl,
            address: nextAddress,
            ownerEmail: nextOwnerEmail,
            ownerEmailVerifiedAt: ownerEmailChanged ? null : beforeState.ownerEmailVerifiedAt,
            ownerPhone: nextOwnerPhone,
        };

        await sql.transaction((tx) => [
            tx`
                UPDATE cafes
                SET
                    name = ${nextName},
                    logo_url = ${nextLogoUrl},
                    address = ${nextAddress},
                    owner_email = ${nextOwnerEmail || null},
                    owner_email_verified_at = CASE WHEN ${ownerEmailChanged} THEN NULL ELSE owner_email_verified_at END,
                    owner_phone = ${nextOwnerPhone || null}
                WHERE slug = ${slug}
            `,
            tx`
                UPDATE cafe_users
                SET
                    email = ${nextOwnerEmail || null},
                    email_verified_at = CASE WHEN ${ownerEmailChanged} THEN NULL ELSE email_verified_at END,
                    phone = ${nextOwnerPhone || null},
                    phone_normalized = ${nextNormalizedOwnerPhone}
                WHERE cafe_id = ${slug}
                  AND role = 'owner'
            `,
            writePlatformAuditLogTx(tx, {
                adminId: auth.admin.id,
                adminEmail: auth.admin.email,
                action: 'platform_update_cafe_metadata',
                targetCafeSlug: slug,
                ip,
                details: cleanReason,
                beforeState,
                afterState,
            }),
        ]);

        return NextResponse.json(
            {
                ok: true,
                message: 'Cafe profile updated',
                cafe: { slug, ...afterState },
            },
            { headers: { 'Cache-Control': 'private, no-store' } }
        );
    } catch (err) {
        if (err?.code === '23505') {
            return NextResponse.json({ message: 'Email or phone already conflicts with another cafe' }, { status: 409 });
        }
        captureServerError({ err, route: '/api/superadmin/cafes/[slug]', message: 'Platform update cafe metadata error' });
        return NextResponse.json({ message: 'Failed to update cafe metadata' }, { status: 500 });
    }
}
