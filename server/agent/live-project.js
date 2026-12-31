'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const { dependencyFingerprint } = require('./dependency-fingerprint');
const { resolvePathWithin } = require('./security');

const OMIT = new Set(['node_modules', '.git', '.bumpai', 'dist', 'build', '.next', '.cache', '.local', 'coverage']);
const CODE = /\.(?:[cm]?[jt]sx?|css|scss)$/i;
const CONFIG = /^(?:package\.json|(?:vite|tsconfig|postcss|tailwind)[^/]*\.[^/]+|vite-plugins\/.*|src\/integrations\/.*)$/;
const digest = value => createHash('sha256').update(value).digest('hex');

/** Includes untracked files and deletions without changing Git's index/HEAD. */
function sourceState(root) {
    const hash = createHash('sha256');
    const config = createHash('sha256');
    const sourceFiles = [];
    let bytes = 0, entries = 0;
    function visit(directory, prefix = '') {
        for (const item of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            if (OMIT.has(item.name) || item.name.startsWith('.env') || item.name.endsWith('.tsbuildinfo')) continue;
            const relative = prefix + item.name;
            const absolute = path.join(directory, item.name);
            if (item.isSymbolicLink()) throw new Error(`Source contains a symbolic link: ${relative}`);
            if (item.isDirectory()) { visit(absolute, relative + '/'); continue; }
            if (!item.isFile()) throw new Error(`Unsupported source entry: ${relative}`);
            const size = fs.statSync(absolute).size;
            bytes += size;
            if (++entries > 20000 || bytes > 512 * 1024 * 1024) throw new Error('Source exceeds the checkpoint size limit.');
            hash.update(relative + '\0').update(String(size) + '\0').update(fs.readFileSync(absolute));
            if (CONFIG.test(relative)) config.update(relative + '\0').update(fs.readFileSync(absolute));
            if (relative.startsWith('src/') && CODE.test(relative)) sourceFiles.push(relative);
        }
    }
    visit(root);
    if (sourceFiles.includes('src/integrations/bump-auth/AuthProvider.tsx')) config.update('\0auth-router-order-v1');
    let dependencies;
    try { dependencies = dependencyFingerprint(root); }
    catch { dependencies = ['package.json', 'package-lock.json', 'bun.lock', 'bunfig.toml'].map(file => {
        try { return fs.readFileSync(path.join(root, file), 'utf8'); } catch { return '[missing]'; }
    }).join('\0'); }
    return { revision: hash.digest('hex'), buildInputs: digest(dependencies + config.digest('hex')), sourceFiles };
}

function readReceipt(root) {
    try { return JSON.parse(fs.readFileSync(path.join(root, '.bumpai', 'verified-build.json'), 'utf8')); }
    catch { return null; }
}

function recordVerifiedBuild(root, before) {
    const after = sourceState(root);
    if (before.revision !== after.revision) throw new Error('Source changed during build verification. Retry the latest revision.');
    fs.mkdirSync(path.join(root, '.bumpai'), { recursive: true });
    fs.writeFileSync(path.join(root, '.bumpai', 'verified-build.json'), JSON.stringify({ revision: after.revision, buildInputs: after.buildInputs }));
    return after;
}

function editablePath(value) {
    if (typeof value !== 'string' || !value || value.length > 1024 || /[\0\r\n\\:]/.test(value)) return false;
    const parts = value.split('/');
    return !parts.some(part => !part || part === '.' || part === '..' || part.startsWith('.') || OMIT.has(part)) &&
        !/\.(?:pem|key|p12|pfx|crt|cer|keystore)$/i.test(value) &&
        /\.(?:[cm]?[jt]sx?|css|scss|html|json|md|txt|svg|yaml|yml|toml)$/i.test(value);
}

/** Synchronous compare-and-write: another editor/agent cannot interleave a write. */
function saveSourceFile(root, { path: relative, content, expectedContent }) {
    if (!editablePath(relative) || typeof content !== 'string' || typeof expectedContent !== 'string' ||
        Buffer.byteLength(content) > 1024 * 1024 || content.includes('\0')) {
        return { status: 400, error: 'Choose a text source file of at most 1 MiB.' };
    }
    const absolute = resolvePathWithin(root, relative);
    if (fs.realpathSync(absolute) !== absolute) return { status: 400, error: 'Linked files cannot be edited.' };
    const stat = fs.lstatSync(absolute);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024) return { status: 400, error: 'This file cannot be edited.' };
    if (fs.readFileSync(absolute, 'utf8') !== expectedContent) return { status: 409, error: 'This file changed. Reload it before saving your edits.' };
    const fd = fs.openSync(absolute, fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW || 0));
    try {
        const opened = fs.fstatSync(fd);
        if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== stat.ino || opened.dev !== stat.dev || fs.realpathSync(absolute) !== absolute ||
            fs.readFileSync(fd, 'utf8') !== expectedContent) return { status: 409, error: 'This file changed. Reload it before saving your edits.' };
        const bytes = Buffer.from(content);
        let written = 0;
        while (written < bytes.length) written += fs.writeSync(fd, bytes, written, bytes.length - written, written);
        fs.ftruncateSync(fd, bytes.length);
    } finally { fs.closeSync(fd); }
    return { status: 200, content };
}

async function checkLiveProject(root, options = {}) {
    let state;
    try { state = sourceState(root); }
    catch (error) { return { success: false, errors: [error.message], fullBuildRequired: true }; }
    const fullBuildRequired = readReceipt(root)?.buildInputs !== state.buildInputs;
    const errors = [];
    try { dependencyFingerprint(root); }
    catch { errors.push('The package manifest or its selected lockfile is missing or invalid.'); }
    let ts;
    try { ts = createRequire(path.join(root, 'package.json'))('typescript'); }
    catch { return { revision: state.revision, success: false, errors: [...errors, 'Project TypeScript dependencies are missing or invalid.'], fullBuildRequired: true }; }
    for (const file of state.sourceFiles) {
        if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
        const source = ts.createSourceFile(file, fs.readFileSync(path.join(root, file), 'utf8'), ts.ScriptTarget.Latest, true);
        for (const error of source.parseDiagnostics) {
            const point = source.getLineAndCharacterOfPosition(error.start || 0);
            errors.push(`${file}:${point.line + 1}:${point.character + 1}: ${ts.flattenDiagnosticMessageText(error.messageText, '\n')}`);
        }
        if (errors.length >= 20) break;
    }
    if (!errors.length) {
        // Ask the actual running Vite pipeline to transform CSS/TS/JS and resolve
        // imports. No bundling, install, typecheck, or restart on this path.
        const request = options.fetch || fetch;
        const origin = options.origin || 'http://127.0.0.1:5173';
        const deadline = Date.now() + 20000;
        const styles = new Set();
        const files = ['index.html', ...state.sourceFiles.filter(file => /\.[cm]?[jt]sx?$/.test(file) && !/\.d\.[cm]?ts$/.test(file))];
        for (const file of files) {
            if (Date.now() > deadline) return { ...state, success: false, unavailable: true, errors: ['Live checks timed out. Try again shortly.'], fullBuildRequired };
            const response = await request(`${origin}/${file.split('/').map(encodeURIComponent).join('/')}`, { signal: AbortSignal.timeout(5000) });
            if (!response.ok) {
                const text = (await response.text()).slice(0, 4000);
                errors.push(`${file}: Vite returned ${response.status}: ${text}`);
            } else {
                const text = await response.text();
                // Tailwind partials imported by the main CSS entry cannot be
                // transformed as standalone modules. Only request styles the
                // actual JS/HTML module graph imports.
                if (file !== 'index.html') {
                    const transformed = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
                    for (const node of transformed.statements) {
                        const specifier = node.moduleSpecifier;
                        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && specifier && ts.isStringLiteral(specifier)) {
                            const url = new URL(specifier.text, origin);
                            if (url.origin === origin && url.pathname.startsWith('/src/') && /\.(?:css|scss)$/.test(url.pathname)) styles.add(url.pathname);
                        }
                    }
                } else {
                    for (const match of text.matchAll(/<link\b[^>]*\bhref=["']([^"']+\.(?:css|scss))["']/g)) {
                        const url = new URL(match[1], origin);
                        if (url.origin === origin) styles.add(url.pathname);
                    }
                }
            }
            if (errors.length >= 5) break;
        }
        for (const style of styles) {
            const response = await request(`${origin}${style}`, { signal: AbortSignal.timeout(5000) });
            if (!response.ok) errors.push(`${style}: Vite returned ${response.status}: ${(await response.text()).slice(0, 4000)}`);
            else await response.body?.cancel();
            if (errors.length >= 5) break;
        }
    }
    const current = sourceState(root);
    if (current.revision !== state.revision) return { ...current, success: false, unavailable: true, errors: [], fullBuildRequired };
    return { revision: state.revision, buildInputs: state.buildInputs, success: errors.length === 0, errors, fullBuildRequired };
}

module.exports = { sourceState, readReceipt, recordVerifiedBuild, editablePath, saveSourceFile, checkLiveProject };

// Project dependencies execute only in this child with a filtered environment,
// never inside the credential-bearing control agent.
if (require.main === module && process.argv[2] === '--check') {
    checkLiveProject(process.argv[3]).then(result => process.stdout.write(JSON.stringify(result))).catch(() => {
        process.stdout.write(JSON.stringify({ success: false, unavailable: true, errors: [] }));
    });
}
