import { pathToFileURL } from 'node:url';
import path from 'node:path';

export function assertLocalLoadTestTarget(rawUrl) {
    let parsed;
    try {
        parsed = new URL(String(rawUrl || ''));
    } catch {
        throw new Error(`Invalid target URL: ${rawUrl}`);
    }
    if (parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
        throw new Error(
            `Refusing load test against non-local host "${parsed.hostname}". Only localhost or 127.0.0.1 is allowed.`
        );
    }
    return parsed;
}

function parseArg(argv, prefix, fallback) {
    const found = argv.find((a) => a.startsWith(prefix));
    return found ? found.slice(prefix.length) : fallback;
}

async function openSseClient({ targetUrl, headers, signal, metrics }) {
    const connectStart = Date.now();
    const res = await fetch(targetUrl, { headers, signal });
    metrics.connectLatenciesMs.push(Date.now() - connectStart);
    if (!res.ok || !res.body) {
        metrics.errors += 1;
        return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
        while (!signal.aborted) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const chunks = buffer.split('\n\n');
            buffer = chunks.pop() || '';
            for (const chunk of chunks) {
                if (chunk.includes('event: new-order') || chunk.includes('event: order-updated')) {
                    metrics.events += 1;
                } else if (chunk.includes('event: connected')) {
                    metrics.connectedEvents += 1;
                } else if (chunk.startsWith(':')) {
                    metrics.pings += 1;
                }
            }
        }
    } catch (err) {
        if (err?.name !== 'AbortError') {
            metrics.errors += 1;
        }
    } finally {
        try {
            reader.releaseLock();
        } catch {
            // ignore
        }
    }
}

export async function runLoadTest({
    baseUrl = process.env.LOAD_TEST_URL || 'http://127.0.0.1:3000',
    cafeSlug = 'CAFE001',
    clients = 10,
    durationSeconds = 10,
    authCookie = process.env.LOAD_TEST_COOKIE || '',
    bearerToken = process.env.LOAD_TEST_TOKEN || '',
} = {}) {
    const base = assertLocalLoadTestTarget(baseUrl);
    const streamUrl = new URL(`/api/orders/${encodeURIComponent(cafeSlug)}/stream`, base).toString();
    const headers = {};
    if (authCookie) headers.cookie = authCookie;
    if (bearerToken) headers.authorization = `Bearer ${bearerToken}`;

    const ac = new AbortController();
    const metrics = {
        clients,
        durationSeconds,
        connectedEvents: 0,
        events: 0,
        pings: 0,
        errors: 0,
        connectLatenciesMs: [],
    };

    const timer = setTimeout(() => ac.abort(), durationSeconds * 1000);
    const startedAt = Date.now();
    await Promise.all(
        Array.from({ length: clients }, () =>
            openSseClient({ targetUrl: streamUrl, headers, signal: ac.signal, metrics })
        )
    );
    clearTimeout(timer);

    const elapsedSec = Math.max((Date.now() - startedAt) / 1000, 0.001);
    const latencies = [...metrics.connectLatenciesMs].sort((a, b) => a - b);
    const p50Ms = latencies.length ? latencies[Math.floor(latencies.length * 0.5)] : 0;
    const p95Ms = latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))] : 0;

    return {
        streamUrl,
        elapsedSec: Number(elapsedSec.toFixed(2)),
        clients,
        connectedEvents: metrics.connectedEvents,
        eventsReceived: metrics.events,
        pingsReceived: metrics.pings,
        errors: metrics.errors,
        messagesPerSecond: Number(((metrics.events + metrics.pings + metrics.connectedEvents) / elapsedSec).toFixed(2)),
        estimatedDbPollsPerSecond: Number(((clients / 4.5)).toFixed(2)),
        connectLatencyMs: { p50: p50Ms, p95: p95Ms },
    };
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
    const argv = process.argv.slice(2);
    const baseUrl = parseArg(argv, '--url=', process.env.LOAD_TEST_URL || 'http://127.0.0.1:3000');
    const cafeSlug = parseArg(argv, '--cafe=', 'CAFE001');
    const clients = Number(parseArg(argv, '--clients=', '10')) || 10;
    const durationSeconds = Number(parseArg(argv, '--seconds=', '10')) || 10;

    runLoadTest({ baseUrl, cafeSlug, clients, durationSeconds })
        .then((summary) => {
            console.log(JSON.stringify(summary, null, 2));
        })
        .catch((err) => {
            console.error('Load test aborted:', err?.message || err);
            process.exit(1);
        });
}
