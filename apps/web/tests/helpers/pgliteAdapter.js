import { PGlite } from '@electric-sql/pglite';

function normalizeParam(val) {
    if (val === undefined) return null;
    if (val instanceof Date) return val.toISOString();
    return val;
}

function buildParameterized(strings, values) {
    let text = '';
    const params = [];
    for (let i = 0; i < strings.length; i++) {
        text += strings[i];
        if (i < values.length) {
            params.push(normalizeParam(values[i]));
            text += `$${params.length}`;
        }
    }
    return { text, params };
}

export function createPgliteSql(pg) {
    async function sql(strings, ...values) {
        const { text, params } = buildParameterized(strings, values);
        const res = await pg.query(text, params);
        return res.rows;
    }

    sql.query = async (text, params = []) => {
        const res = await pg.query(text, params.map(normalizeParam));
        return res.rows;
    };

    sql.exec = async (sqlText) => {
        return pg.exec(sqlText);
    };

    sql.transaction = async (callback) => {
        const queued = [];
        const tx = (strings, ...values) => {
            queued.push(buildParameterized(strings, values));
            return queued.length - 1;
        };
        const returned = callback(tx);
        const descriptors = Array.isArray(returned) && returned.every((item) => typeof item !== 'number')
            ? returned
            : queued;

        await pg.exec('BEGIN');
        try {
            const results = [];
            for (const q of descriptors) {
                const res = await pg.query(q.text, q.params);
                results.push(res.rows);
            }
            await pg.exec('COMMIT');
            return results;
        } catch (err) {
            await pg.exec('ROLLBACK').catch(() => {});
            throw err;
        }
    };

    return sql;
}

export async function createInMemoryPostgres() {
    const pg = new PGlite();
    await pg.waitReady;
    const sql = createPgliteSql(pg);
    return { pg, sql };
}
