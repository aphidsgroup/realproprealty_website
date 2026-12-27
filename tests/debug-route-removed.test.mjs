// Regression test: /api/debug was a public, unauthenticated endpoint that exposed
// database connection details. It must not exist, under any Next.js file layout.
// Static check only: no app code is executed and no environment files are read.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_EXT = /\.(ts|tsx|js|jsx)$/;

function listHandlers(root) {
    const handlers = [];
    for (const [router, dir] of [
        ['app', 'app'],
        ['app', 'src/app'],
        ['pages', 'pages'],
        ['pages', 'src/pages'],
    ]) {
        const base = path.join(root, dir);
        if (!existsSync(base)) continue;

        for (const entry of readdirSync(base, { recursive: true })) {
            if (!SOURCE_EXT.test(entry)) continue;
            let segments = entry.replace(SOURCE_EXT, '').split(path.sep);

            if (router === 'app') {
                if (segments.pop() !== 'route') continue;
                // Route groups "(name)" and parallel slots "@name" are not part of the URL.
                segments = segments.filter((s) => !/^\(.*\)$/.test(s) && !s.startsWith('@'));
            } else {
                if (segments[0] !== 'api') continue;
                if (segments.at(-1) === 'index') segments.pop();
            }
            handlers.push({ file: path.join(dir, entry), segments });
        }
    }
    return handlers;
}

function servesDebug(segments) {
    // Anything at or below a literal /api/debug.
    if (segments[0] === 'api' && segments[1]?.toLowerCase() === 'debug') return true;

    // Dynamic handlers that would also answer /api/debug, e.g. api/[name] or api/[...path].
    const target = ['api', 'debug'];
    for (let i = 0; i < segments.length; i++) {
        if (/^\[\[\.\.\..+\]\]$/.test(segments[i])) return true;
        if (i >= target.length) return false;
        if (/^\[\.\.\..+\]$/.test(segments[i])) return true;
        if (segments[i] !== target[i] && !/^\[.+\]$/.test(segments[i])) return false;
    }
    return segments.length === target.length;
}

const findDebugHandlers = (root) =>
    listHandlers(root).filter((h) => servesDebug(h.segments)).map((h) => h.file);

test('no route handler serves /api/debug', () => {
    // Guard against a vacuous pass if the app directory is moved.
    assert.ok(listHandlers(REPO_ROOT).length > 0, 'expected to discover the existing API route handlers');
    assert.deepEqual(findDebugHandlers(REPO_ROOT), []);
});

test('no rewrite or deployment config refers to /api/debug', () => {
    for (const name of ['next.config.js', 'next.config.mjs', 'next.config.ts', 'vercel.json']) {
        const file = path.join(REPO_ROOT, name);
        if (!existsSync(file)) continue;
        assert.ok(!/\/api\/debug\b/i.test(readFileSync(file, 'utf8')), `${name} must not refer to /api/debug`);
    }
});

test('the guard detects reintroduction and ignores unrelated routes', async (t) => {
    const cases = [
        ['app/api/debug/route.ts', true],
        ['app/api/debug/route.js', true],
        ['app/api/debug/db/route.ts', true],
        ['app/(internal)/api/(tools)/debug/route.ts', true],
        ['app/api/[name]/route.ts', true],
        ['app/api/[...path]/route.ts', true],
        ['app/api/[[...path]]/route.ts', true],
        ['app/api/debug/[[...path]]/route.ts', true],
        ['src/app/api/debug/route.ts', true],
        ['pages/api/debug.ts', true],
        ['pages/api/debug/index.ts', true],
        ['src/pages/api/debug.js', true],
        ['app/api/leads/route.ts', false],
        ['app/api/leads/[...path]/route.ts', false],
        ['app/api/properties/[slug]/stats/route.ts', false],
        ['app/p/[slug]/page.tsx', false],
    ];

    for (const [file, detected] of cases) {
        await t.test(`${detected ? 'detects' : 'ignores'} ${file}`, () => {
            const root = mkdtempSync(path.join(tmpdir(), 'debug-route-guard-'));
            try {
                mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
                writeFileSync(path.join(root, file), '');
                assert.deepEqual(findDebugHandlers(root), detected ? [path.normalize(file)] : []);
            } finally {
                rmSync(root, { recursive: true, force: true });
            }
        });
    }
});
