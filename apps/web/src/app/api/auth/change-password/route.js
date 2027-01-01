import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { executeAuthenticatedPasswordChange } from '@/lib/passwordChange';

export const runtime = 'nodejs';

export async function POST(request) {
    const originErr = verifySameOrigin(request);
    if (originErr) return originErr;

    const auth = await requireAuth(request, { allowMustChangePassword: true, allowUnverifiedEmail: true });
    if (auth.errorResponse) return auth.errorResponse;

    return executeAuthenticatedPasswordChange(request, auth, {
        route: '/api/auth/change-password',
        auditAction: 'user_password_changed',
    });
}
