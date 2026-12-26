import crypto from 'node:crypto';

export interface EmailMessage {
    to: string;
    subject: string;
    html: string;
    text: string;
    template: string;
    cafeSlug?: string;
}

export interface EmailSendResult {
    ok: boolean;
    provider: string;
    status: 'sent' | 'skipped' | 'failed';
    messageId?: string;
    errorCode?: string;
}

export type EmailProviderFn = (message: EmailMessage) => Promise<EmailSendResult>;

let customTestProvider: EmailProviderFn | null = null;

export function setEmailProviderForTests(provider: EmailProviderFn | null): void {
    customTestProvider = provider;
}

export function isEmailDeliveryConfigured(): boolean {
    if (customTestProvider) return true;
    const apiKey = process.env.RESEND_API_KEY?.trim();
    const mailFrom = process.env.MAIL_FROM?.trim();
    return Boolean(apiKey && mailFrom);
}

export function hashSecretToken(rawValue: string): string {
    return crypto.createHash('sha256').update(String(rawValue), 'utf8').digest('hex');
}

export function constantTimeHexEqual(aHex: string, bHex: string): boolean {
    if (typeof aHex !== 'string' || typeof bHex !== 'string' || !aHex || aHex.length !== bHex.length) {
        return false;
    }
    return crypto.timingSafeEqual(Buffer.from(aHex, 'utf8'), Buffer.from(bHex, 'utf8'));
}

async function resendEmailProvider(message: EmailMessage): Promise<EmailSendResult> {
    const apiKey = process.env.RESEND_API_KEY?.trim();
    const mailFrom = process.env.MAIL_FROM?.trim();

    if (!apiKey || !mailFrom) {
        console.warn('Email delivery skipped: RESEND_API_KEY or MAIL_FROM is not configured');
        return {
            ok: false,
            provider: 'resend',
            status: 'skipped',
            errorCode: 'missing_config',
        };
    }

    try {
        const res = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                from: mailFrom,
                to: [message.to],
                subject: message.subject,
                html: message.html,
                text: message.text,
            }),
        });

        const data = (await res.json().catch(() => ({}))) as { id?: string; name?: string };
        if (!res.ok) {
            console.warn('Resend API rejected email delivery:', {
                status: res.status,
                name: data?.name || 'unknown',
                template: message.template,
            });
            return {
                ok: false,
                provider: 'resend',
                status: 'failed',
                errorCode: `http_${res.status}`,
            };
        }

        return {
            ok: true,
            provider: 'resend',
            status: 'sent',
            messageId: data?.id || '',
        };
    } catch {
        return {
            ok: false,
            provider: 'resend',
            status: 'failed',
            errorCode: 'network_error',
        };
    }
}

export async function sendAndLogEmail(
    sql: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown[]>,
    message: EmailMessage
): Promise<EmailSendResult> {
    const providerFn = customTestProvider || resendEmailProvider;
    const result = await providerFn(message);

    // Log delivery metadata only (never store secrets, reset tokens, OTPs, or email bodies)
    try {
        await sql`
            INSERT INTO email_outbox (
                id, cafe_slug, recipient, template, provider, status, provider_message_id, error_code
            )
            VALUES (
                ${crypto.randomUUID()},
                ${String(message.cafeSlug || '').slice(0, 80)},
                ${String(message.to || '').slice(0, 160)},
                ${String(message.template || 'generic').slice(0, 64)},
                ${String(result.provider || 'resend').slice(0, 32)},
                ${String(result.status || 'failed').slice(0, 24)},
                ${String(result.messageId || '').slice(0, 120)},
                ${String(result.errorCode || '').slice(0, 64)}
            )
        `;
    } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code !== '42P01') {
            console.error('Email outbox log write failed:', code || 'unknown');
        }
    }

    return result;
}
