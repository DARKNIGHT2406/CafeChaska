import readline from 'node:readline/promises';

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

function getArgConfirmHost(argv) {
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg.startsWith('--confirm-host=')) {
            return arg.slice('--confirm-host='.length).trim();
        }
        if (arg === '--confirm-host' && argv[i + 1]) {
            return String(argv[i + 1]).trim();
        }
    }
    return '';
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

    const suppliedFlagHost = getArgConfirmHost(argv);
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
