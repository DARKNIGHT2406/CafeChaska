import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import { recordCafeAudit } from '@/lib/auditLog';
import { getTrialDays, isSignupEnabled } from '@/lib/billing';
import { MAX_CAFE_NAME_LENGTH, sanitizeCafeName } from '@/lib/cafeValidation';
import { hashSecretToken, sendAndLogEmail } from '@/lib/emailProvider';
import { validateNewPassword } from '@/lib/passwordPolicy';
import { enforcePersistentRateLimit, getClientIp } from '@/lib/rateLimit';
import { attachAuthCookie, signCafeToken } from '@/lib/serverAuth';

export const runtime = 'nodejs';

export async function GET() {
    return NextResponse.json({
        signupEnabled: isSignupEnabled(),
        captchaEnabled: Boolean(process.env.CAPTCHA_SECRET_KEY),
    });
}

const TOS_VERSION = '2026-12-20';
const BCRYPT_COST = 12;

const SignupSchema = z.object({
    cafeName: z.string().trim().min(2, 'Cafe name must be at least 2 characters').max(MAX_CAFE_NAME_LENGTH),
    ownerName: z.string().trim().min(1, 'Owner name is required').max(60),
    email: z.string().trim().email('Valid email is required').max(160),
    phone: z
        .string()
        .trim()
        .min(7, 'Valid phone number is required')
        .max(24)
        .refine((v) => /^[0-9+\-\s()]{7,20}$/.test(v), 'Enter a valid phone number'),
    password: z.string().min(1, 'Password is required'),
    acceptTerms: z.literal(true, { errorMap: () => ({ message: 'You must accept the Terms & Privacy Policy' }) }),
    captchaToken: z.string().optional(),
});

function toSlugBase(cafeName) {
    const clean = String(cafeName || '')
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 28);
    return clean.length >= 3 ? clean : `CAFE-${clean || 'NEW'}`.slice(0, 28);
}

async function generateUniqueCafeSlug(sql, cafeName) {
    const base = toSlugBase(cafeName);
    const firstTry = await sql`SELECT slug FROM cafes WHERE slug = ${base} LIMIT 1`;
    if (firstTry.length === 0) return base;

    for (let i = 0; i < 8; i++) {
        const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
        const candidate = `${base.slice(0, 34)}-${suffix}`;
        const hit = await sql`SELECT slug FROM cafes WHERE slug = ${candidate} LIMIT 1`;
        if (hit.length === 0) return candidate;
    }
    return `CAFE-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

async function verifyOptionalCaptcha(token, ip) {
    const verifyUrl = process.env.CAPTCHA_VERIFY_URL?.trim();
    const secret = process.env.CAPTCHA_SECRET?.trim();
    if (!verifyUrl || !secret) return true;
    if (!token || typeof token !== 'string') return false;

    try {
        const res = await fetch(verifyUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ secret, response: token, remoteip: ip }),
        });
        const data = await res.json().catch(() => ({}));
        return Boolean(res.ok && data?.success);
    } catch {
        return false;
    }
}

export async function POST(request) {
    try {
        if (!isSignupEnabled()) {
            return NextResponse.json({ message: 'Self-serve signup is currently disabled' }, { status: 403 });
        }

        await ensureSchema();
        const sql = getSql();
        const ip = getClientIp(request);

        const limited = await enforcePersistentRateLimit(sql, request, {
            keyPrefix: 'public-signup-ip',
            includeIp: true,
            maxRequests: 10,
            windowMs: 15 * 60_000,
        });
        if (limited) return limited;

        const body = await request.json().catch(() => ({}));
        const parsed = SignupSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { message: parsed.error?.issues?.[0]?.message || 'Invalid signup fields' },
                { status: 400 }
            );
        }

        const captchaOk = await verifyOptionalCaptcha(parsed.data.captchaToken, ip);
        if (!captchaOk) {
            return NextResponse.json({ message: 'Verification challenge failed. Please try again.' }, { status: 400 });
        }

        const cleanCafeName = sanitizeCafeName(parsed.data.cafeName);
        const cleanOwnerName = sanitizeCafeName(parsed.data.ownerName);
        const cleanEmail = parsed.data.email.toLowerCase();
        const cleanPhone = parsed.data.phone;
        if (!cleanCafeName || !cleanOwnerName) {
            return NextResponse.json({ message: 'Valid cafe name and owner name are required' }, { status: 400 });
        }

        const cafeSlug = await generateUniqueCafeSlug(sql, cleanCafeName);
        const pwCheck = validateNewPassword(parsed.data.password, {
            cafeSlug,
            cafeName: cleanCafeName,
        });
        if (!pwCheck.valid) {
            return NextResponse.json({ message: pwCheck.error }, { status: 400 });
        }

        const passwordHash = await bcrypt.hash(parsed.data.password, BCRYPT_COST);
        const cafeId = crypto.randomUUID();
        const ownerUserId = `owner-${cafeSlug}`;
        const trialDays = getTrialDays();

        // Determine default active plan dynamically from plans table
        const planRows = await sql`
            SELECT code FROM plans
            WHERE is_active = true
            ORDER BY price_inr_monthly ASC
            LIMIT 1
        `.catch(() => []);
        const defaultPlanCode = planRows[0]?.code || 'starter';

        await sql`
            INSERT INTO cafes (
                id, slug, name, password, theme, token_version, owner_email, owner_phone, owner_email_verified_at
            )
            VALUES (
                ${cafeId}, ${cafeSlug}, ${cleanCafeName}, ${passwordHash}, 'japandi', 1, ${cleanEmail}, ${cleanPhone}, NULL
            )
        `;

        await sql`
            INSERT INTO cafe_users (
                id, cafe_id, name, username, email, phone, email_verified_at, password_hash, role, is_active, must_change_password, token_version
            )
            VALUES (
                ${ownerUserId}, ${cafeSlug}, ${cleanOwnerName}, 'owner', ${cleanEmail}, ${cleanPhone}, NULL, ${passwordHash}, 'owner', true, false, 1
            )
        `;

        await sql`
            INSERT INTO subscriptions (
                id, cafe_slug, plan_code, status, trial_ends_at
            )
            VALUES (
                ${crypto.randomUUID()},
                ${cafeSlug},
                ${defaultPlanCode},
                'trialing',
                NOW() + (${trialDays} * INTERVAL '1 day')
            )
            ON CONFLICT (cafe_slug) DO NOTHING
        `;

        await sql`
            INSERT INTO tos_acceptances (id, cafe_slug, user_id, document, version, ip)
            VALUES
                (${crypto.randomUUID()}, ${cafeSlug}, ${ownerUserId}, 'terms', ${TOS_VERSION}, ${ip}),
                (${crypto.randomUUID()}, ${cafeSlug}, ${ownerUserId}, 'privacy', ${TOS_VERSION}, ${ip})
        `;

        const verificationCode = String(crypto.randomInt(100000, 1000000));
        const codeHash = hashSecretToken(`${ownerUserId}:${cleanEmail}:${verificationCode}`);
        await sql`
            INSERT INTO email_verification_codes (
                id, cafe_id, user_id, email, code_hash, attempts, expires_at
            )
            VALUES (
                ${crypto.randomUUID()}, ${cafeSlug}, ${ownerUserId}, ${cleanEmail}, ${codeHash}, 0, NOW() + INTERVAL '10 minutes'
            )
        `;

        await Promise.all([
            sendAndLogEmail(sql, {
                to: cleanEmail,
                cafeSlug,
                template: 'welcome_and_verify',
                subject: `Welcome to Cafe Chaska — Verify your ${cleanCafeName} account`,
                text: `Welcome ${cleanOwnerName}! Your Cafe ID is ${cafeSlug} (14-day free trial started). Enter verification code ${verificationCode} within 10 minutes to verify your email.`,
                html: `<p>Welcome <strong>${cleanOwnerName}</strong>!</p><p>Your Cafe ID is <strong>${cafeSlug}</strong> and your ${trialDays}-day free trial is active.</p><p>Your email verification code is: <strong style="font-size:20px;letter-spacing:3px;">${verificationCode}</strong> (expires in 10 minutes).</p>`,
            }),
            recordCafeAudit(sql, {
                cafeSlug,
                actorUserId: ownerUserId,
                actorName: cleanOwnerName,
                actorRole: 'owner',
                action: 'signup_created',
                targetType: 'cafe',
                targetId: cafeSlug,
                ip,
                details: `plan=${defaultPlanCode};trialDays=${trialDays}`,
            }),
        ]);

        const token = signCafeToken(
            { id: cafeId, slug: cafeSlug, name: cleanCafeName, tokenVersion: 1 },
            { id: ownerUserId, role: 'owner', name: cleanOwnerName, tokenVersion: 1 }
        );
        const response = NextResponse.json(
            {
                cafe: { id: cafeId, slug: cafeSlug, name: cleanCafeName, theme: 'japandi' },
                user: {
                    id: ownerUserId,
                    name: cleanOwnerName,
                    username: 'owner',
                    email: cleanEmail,
                    emailVerified: false,
                    role: 'owner',
                },
                verificationRequired: true,
            },
            { status: 201 }
        );
        return attachAuthCookie(response, token, request);
    } catch (err) {
        console.error('Public signup error:', err?.code || 'unknown');
        return NextResponse.json({ message: 'Failed to create cafe account' }, { status: 500 });
    }
}
