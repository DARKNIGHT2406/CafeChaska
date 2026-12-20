import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import Sidebar from '@/components/Sidebar';
import { CafeProvider } from '@/context/CafeContext';
import { isBillingEnabled, loadCafeEntitlement } from '@/lib/billing';
import { getCafeBySlug } from '@/lib/cafeSettings';
import { ensureSchema, getSql } from '@/lib/db';
import { getDefaultRouteForRole, hasPermission, normalizeRole, PERMISSIONS } from '@/lib/permissions';
import { getTokenVersionFromPayload, verifyJwtToken } from '@/lib/serverAuth';

function isMissingSchemaPart(err) {
    const code = err?.code;
    const msg = String(err?.message || '').toLowerCase();
    return code === '42P01' || code === '42703' || (msg.includes('relation') && msg.includes('does not exist'));
}

async function loadAuthenticatedSession(cafeSlug) {
    try {
        const cookieStore = await cookies();
        const token = cookieStore.get('token')?.value;
        if (!token) return null;

        const decoded = verifyJwtToken(token);
        const tokenSlug = decoded?.cafeSlug || decoded?.cafe?.slug;
        const tokenRole = normalizeRole(decoded?.role || 'owner');
        const userId = decoded?.userId || (tokenSlug ? `owner-${tokenSlug}` : '');
        const tokenVersion = getTokenVersionFromPayload(decoded);
        if (tokenSlug !== cafeSlug || !tokenRole || !userId || tokenVersion === null) return null;

        await ensureSchema();
        const sql = getSql();

        let userRow = null;
        let cafeUsersMissing = false;
        try {
            const userRows = await sql`
                SELECT id, cafe_id, name, username, email, email_verified_at, phone, role,
                       is_active, must_change_password,
                       COALESCE(email_verification_required, false) AS email_verification_required,
                       COALESCE(token_version, 1) AS token_version
                FROM cafe_users
                WHERE id = ${userId} AND cafe_id = ${cafeSlug}
                LIMIT 1
            `;
            userRow = userRows[0] || null;
        } catch (err) {
            if (err?.code === '42703') {
                try {
                    const pre007Rows = await sql`
                        SELECT id, cafe_id, name, username, email, email_verified_at, phone, role,
                               is_active, must_change_password, COALESCE(token_version, 1) AS token_version
                        FROM cafe_users
                        WHERE id = ${userId} AND cafe_id = ${cafeSlug}
                        LIMIT 1
                    `;
                    userRow = pre007Rows[0] || null;
                } catch (err2) {
                    if (err2?.code === '42703') {
                        const pre004Rows = await sql`
                            SELECT id, cafe_id, name, username, email, role,
                                   is_active, must_change_password, COALESCE(token_version, 1) AS token_version
                            FROM cafe_users
                            WHERE id = ${userId} AND cafe_id = ${cafeSlug}
                            LIMIT 1
                        `;
                        userRow = pre004Rows[0] || null;
                    } else {
                        throw err2;
                    }
                }
            } else if (isMissingSchemaPart(err)) {
                cafeUsersMissing = true;
            } else {
                throw err;
            }
        }

        let user = null;
        if (userRow) {
            if (userRow.is_active === false || Number(userRow.token_version) !== tokenVersion) {
                return null;
            }
            const liveRole = normalizeRole(userRow.role);
            if (!liveRole) return null;
            user = {
                id: userRow.id,
                cafeId: userRow.cafe_id,
                name: userRow.name,
                username: userRow.username,
                email: userRow.email || null,
                emailVerified: Boolean(userRow.email_verified_at),
                emailVerificationRequired: Boolean(userRow.email_verification_required && !userRow.email_verified_at),
                phone: userRow.phone || '',
                role: liveRole,
                isActive: true,
                mustChangePassword: Boolean(userRow.must_change_password),
                tokenVersion: Number(userRow.token_version),
            };
        } else if (
            tokenRole === 'owner' &&
            (cafeUsersMissing || !decoded?.userId || userId === `owner-${cafeSlug}`)
        ) {
            if (!cafeUsersMissing) {
                const existingOwner = await sql`
                    SELECT id FROM cafe_users
                    WHERE cafe_id = ${cafeSlug} AND username = 'owner'
                    LIMIT 1
                `;
                if (existingOwner.length > 0) {
                    return null;
                }
            }
            const rows = await sql`
                SELECT COALESCE(token_version, 1) AS token_version
                FROM cafes
                WHERE slug = ${cafeSlug}
                LIMIT 1
            `;
            if (rows.length === 0 || Number(rows[0].token_version) !== tokenVersion) {
                return null;
            }
            user = {
                id: `owner-${cafeSlug}`,
                cafeId: cafeSlug,
                name: decoded?.name || cafeSlug,
                username: 'owner',
                email: null,
                role: 'owner',
                isActive: true,
                mustChangePassword: false,
                tokenVersion: Number(rows[0].token_version),
            };
        } else {
            return null;
        }

        const cafe = await getCafeBySlug(cafeSlug);
        if (!cafe) return null;
        const billingEnabled = isBillingEnabled();
        let entitlement = null;
        if (billingEnabled) {
            try {
                entitlement = await loadCafeEntitlement(sql, cafeSlug);
            } catch (billingErr) {
                if (!isMissingSchemaPart(billingErr)) throw billingErr;
            }
        }
        return { cafe, user, billingEnabled, entitlement };
    } catch {
        return null;
    }
}

export async function generateMetadata({ params }) {
    const { cafe_slug } = await params;
    const session = await loadAuthenticatedSession(cafe_slug);
    const displayName = session?.cafe?.name || cafe_slug;
    return {
        title: {
            default: `${displayName} | Dashboard`,
            template: `${displayName} | %s`,
        },
    };
}

export default async function CafeLayout({ children, params }) {
    const { cafe_slug } = await params;
    const session = await loadAuthenticatedSession(cafe_slug);
    if (!session) {
        redirect('/login');
    }

    const headerList = await headers();
    const pathname = headerList.get('x-pathname') || '';

    if (session.user.emailVerificationRequired && !pathname.endsWith('/verify-email')) {
        redirect(`/${cafe_slug}/verify-email`);
    }

    if (session.user.mustChangePassword && !pathname.endsWith('/change-password')) {
        redirect(`/${cafe_slug}/change-password`);
    }

    if (pathname.includes('/settings') && !hasPermission(session.user.role, PERMISSIONS.SETTINGS_MANAGE)) {
        redirect(getDefaultRouteForRole(cafe_slug, session.user.role));
    }
    if (pathname.includes('/table-management') && !hasPermission(session.user.role, PERMISSIONS.TABLES_VIEW)) {
        redirect(getDefaultRouteForRole(cafe_slug, session.user.role));
    }
    if (pathname.includes('/dashboard') && !hasPermission(session.user.role, PERMISSIONS.DASHBOARD_VIEW)) {
        redirect(getDefaultRouteForRole(cafe_slug, session.user.role));
    }

    return (
        <CafeProvider
            cafeSlug={cafe_slug}
            initialCafe={session.cafe}
            initialUser={session.user}
            initialBillingEnabled={Boolean(session.billingEnabled)}
            initialEntitlement={session.entitlement || null}
        >
            <div className="bg-cream min-h-screen font-sans overflow-x-hidden">
                <Sidebar cafeSlug={cafe_slug} />
                <main className="min-w-0 md:ml-64 p-4 pt-20 md:p-8 animate-in fade-in duration-500">
                    {children}
                </main>
            </div>
        </CafeProvider>
    );
}
