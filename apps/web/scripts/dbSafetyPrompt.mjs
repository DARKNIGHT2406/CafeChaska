import readline from 'node:readline/promises';

export const VALID_APP_ENV_LABELS = ['production', 'staging', 'development'];

export function parseTargetDatabaseInfo(dbUrl) {
    try {
        const parsed = new URL(String(dbUrl || ''));
        return {
            host: parsed.host || parsed.hostname || 'unknown-host',
            database: parsed.pathname.replace(/^\//, '') || '(default)',
        };
    } catch {
        return {
            host: 'invalid-or-unparseable-url',
            database: '(unknown)',
        };
    }
}

export function getCliFlagValue(argv, flagName) {
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg.startsWith(`${flagName}=`)) {
            return arg.slice(flagName.length + 1).trim();
        }
        if (arg === flagName && argv[i + 1]) {
            return String(argv[i + 1]).trim();
        }
    }
    const npmConfigKey = `npm_config_${String(flagName || '').replace(/^--/, '').replace(/-/g, '_')}`;
    if (process.env[npmConfigKey] && String(process.env[npmConfigKey]).trim() !== 'true') {
        return String(process.env[npmConfigKey]).trim();
    }
    return '';
}

export function assertAppEnvLabel({
    appEnvLabel = process.env.APP_ENV_LABEL,
    vercelEnv = process.env.VERCEL_ENV,
    expectedTarget = '',
    operationType = 'script',
} = {}) {
    const label = String(appEnvLabel || '').trim().toLowerCase();
    if (!VALID_APP_ENV_LABELS.includes(label)) {
        throw new Error(
            `Aborted ${operationType}: APP_ENV_LABEL is required and must be one of ${VALID_APP_ENV_LABELS.join(', ')}.`
        );
    }

    const vEnv = String(vercelEnv || '').trim().toLowerCase();
    if (vEnv === 'production' && label !== 'production') {
        throw new Error(
            `Aborted ${operationType}: APP_ENV_LABEL="${label}" cannot be used when VERCEL_ENV="production".`
        );
    }
    if (label === 'production' && (vEnv === 'preview' || vEnv === 'development')) {
        throw new Error(
            `Aborted ${operationType}: APP_ENV_LABEL="production" cannot be used when VERCEL_ENV="${vEnv}".`
        );
    }

    if (expectedTarget) {
        const target = String(expectedTarget).trim().toLowerCase();
        if (label !== target) {
            throw new Error(
                `Aborted ${operationType}: APP_ENV_LABEL="${label}" does not match expected target "${target}".`
            );
        }
    }

    if (operationType === 'seed' && (label === 'production' || vEnv === 'production')) {
        throw new Error('Aborted seed: seed scripts must NEVER run against production.');
    }

    return label;
}

export async function confirmDatabaseWrite({
    dbUrl,
    actionLabel = 'database write',
    argv = process.argv,
    isInteractive = Boolean(process.stdin?.isTTY && process.stdout?.isTTY),
    askFn = null,
}) {
    const { host, database } = parseTargetDatabaseInfo(dbUrl);
    console.log(`Target database host: ${host} (database: ${database})`);

    const suppliedFlagHost = getCliFlagValue(argv, '--confirm-host');
    if (suppliedFlagHost) {
        if (suppliedFlagHost !== host) {
            throw new Error(`Aborted ${actionLabel}: --confirm-host="${suppliedFlagHost}" does not match target host "${host}"`);
        }
        return { confirmed: true, host, database };
    }

    if (!isInteractive && !askFn) {
        throw new Error(
            `Aborted ${actionLabel}: confirmation required in non-interactive mode. Re-run interactively or pass --confirm-host=${host}`
        );
    }

    let answer = '';
    if (askFn) {
        answer = await askFn(`Type exact target host (${host}) or YES to proceed with ${actionLabel}: `);
    } else {
        const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout,
        });
        try {
            answer = await rl.question(`Type exact target host (${host}) or YES to proceed with ${actionLabel}: `);
        } finally {
            rl.close();
        }
    }

    const trimmed = String(answer || '').trim();
    if (trimmed !== 'YES' && trimmed !== host) {
        throw new Error(`Aborted ${actionLabel}: confirmation rejected.`);
    }

    return { confirmed: true, host, database };
}
