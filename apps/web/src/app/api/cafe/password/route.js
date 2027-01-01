import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { executeAuthenticatedPasswordChange } from '@/lib/passwordChange';

export const runtime = 'nodejs';

export async function PATCH(request) {
    const originError = verifySameOrigin(request);
    if (originError) return originError;

    const auth = await requireAuth(request, { role: 'owner', allowMustChangePassword: true, allowUnverifiedEmail: true });
    if (auth.errorResponse) return auth.errorResponse;

    return executeAuthenticatedPasswordChange(request, auth, {
        route: '/api/cafe/password',
        auditAction: 'owner_password_changed',
    });
}
