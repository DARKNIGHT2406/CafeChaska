export const CAPTCHA_PROVIDERS = {
    turnstile: {
        id: 'turnstile',
        label: 'Cloudflare Turnstile',
        scriptSrc: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
        globalKey: 'turnstile',
        cspHints: {
            scriptSrc: 'https://challenges.cloudflare.com',
            frameSrc: 'https://challenges.cloudflare.com',
        },
    },
    hcaptcha: {
        id: 'hcaptcha',
        label: 'hCaptcha',
        scriptSrc: 'https://js.hcaptcha.com/1/api.js?render=explicit',
        globalKey: 'hcaptcha',
        cspHints: {
            scriptSrc: 'https://js.hcaptcha.com',
            frameSrc: 'https://newassets.hcaptcha.com',
        },
    },
    recaptcha: {
        id: 'recaptcha',
        label: 'Google reCAPTCHA',
        scriptSrc: 'https://www.google.com/recaptcha/api.js?render=explicit',
        globalKey: 'grecaptcha',
        cspHints: {
            scriptSrc: 'https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/',
            frameSrc: 'https://www.google.com/recaptcha/',
        },
    },
};

export function isValidCaptchaVerifyUrl(rawUrl) {
    try {
        const parsed = new URL(String(rawUrl || '').trim());
        if (parsed.protocol === 'https:') return true;
        if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
            return true;
        }
        return false;
    } catch {
        return false;
    }
}

export function resolveCaptchaProvider({ explicitProvider = '', verifyUrl = '' } = {}) {
    const clean = String(explicitProvider || '').trim().toLowerCase();
    if (clean === 'turnstile' || clean === 'hcaptcha' || clean === 'recaptcha') {
        return clean;
    }
    const lowerUrl = String(verifyUrl || '').toLowerCase();
    if (lowerUrl.includes('hcaptcha.com')) return 'hcaptcha';
    if (lowerUrl.includes('google.com') || lowerUrl.includes('recaptcha.net')) return 'recaptcha';
    return 'turnstile';
}

/**
 * Computes non-secret CAPTCHA configuration returned by GET /api/auth/signup.
 * Never exposes CAPTCHA_SECRET_KEY or CAPTCHA_VERIFY_URL.
 */
export function getServerSignupCaptchaConfig(env = process.env) {
    const secretConfigured = Boolean(env?.CAPTCHA_SECRET_KEY && String(env.CAPTCHA_SECRET_KEY).trim());
    const verifyUrl = env?.CAPTCHA_VERIFY_URL ? String(env.CAPTCHA_VERIFY_URL).trim() : '';
    const siteKey = env?.NEXT_PUBLIC_CAPTCHA_SITE_KEY ? String(env.NEXT_PUBLIC_CAPTCHA_SITE_KEY).trim() : '';
    const provider = resolveCaptchaProvider({
        explicitProvider: env?.NEXT_PUBLIC_CAPTCHA_PROVIDER || env?.CAPTCHA_PROVIDER || '',
        verifyUrl,
    });
    const verifyUrlValid = !secretConfigured || isValidCaptchaVerifyUrl(verifyUrl);
    const misconfigured = Boolean(secretConfigured && (!siteKey || !verifyUrlValid));

    return {
        captchaRequired: secretConfigured,
        captchaEnabled: secretConfigured,
        captchaSiteKey: secretConfigured ? siteKey : '',
        captchaProvider: provider,
        captchaMisconfigured: misconfigured,
        ...(misconfigured && !siteKey
            ? { captchaConfigError: 'CAPTCHA is enabled on the server but NEXT_PUBLIC_CAPTCHA_SITE_KEY is missing.' }
            : misconfigured
              ? { captchaConfigError: 'CAPTCHA verification endpoint is missing or invalid on the server.' }
              : {}),
    };
}

/**
 * Validates client signup submission readiness before posting to /api/auth/signup
 * so misconfigured or uncompleted challenges fail loudly in the UI instead of sending blank 400s.
 */
export function evaluateClientCaptchaSubmission({
    captchaRequired,
    captchaSiteKey,
    captchaMisconfigured,
    captchaToken,
}) {
    if (!captchaRequired) {
        return { ok: true, token: '' };
    }
    if (captchaMisconfigured || !String(captchaSiteKey || '').trim()) {
        return {
            ok: false,
            message: 'Security verification is enabled on the server, but CAPTCHA client configuration (site key or verification URL) is missing. Please contact support.',
        };
    }
    const cleanToken = typeof captchaToken === 'string' ? captchaToken.trim() : '';
    if (!cleanToken) {
        return {
            ok: false,
            message: 'Please complete the security verification challenge before creating your account.',
        };
    }
    return { ok: true, token: cleanToken };
}
