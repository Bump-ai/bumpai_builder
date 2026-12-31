const path = require('node:path');
const { spawn } = require('node:child_process');

async function prepareImports() {
    try {
        const { repairProjectImports } = require('./compile-preflight.js');
        const result = await repairProjectImports(process.cwd());
        for (const repair of result.repairs) {
            console.log(`[Build preflight] ${repair.path}: ${repair.message}`);
        }
    } catch (error) {
        console.warn(`[Build preflight] Could not repair imports: ${error.message}`);
    }
}

function run(command, args, shell = false, input) {
    const env = { ...process.env, NO_COLOR: '1' };
    delete env.FORCE_COLOR;
    return new Promise((resolve) => {
        const child = spawn(command, args, { cwd: process.cwd(), stdio: input ? ['pipe', 'inherit', 'inherit'] : 'inherit', env, shell });
        if (input) {
            child.stdin.on('error', error => { if (error.code !== 'EPIPE') console.error(error.message); });
            child.stdin.end(input);
        }
        child.on('error', (error) => {
            console.error(`Could not start build process: ${error.message}`);
            resolve(1);
        });
        child.on('close', (code) => resolve(code ?? 1));
    });
}

async function verifyProjectBuild() {
    if (process.argv[2] === '--prepare-imports') return prepareImports();
    if (process.argv[2] === '--check-auth-router') {
        const sourceFiles = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
        return require('./auth-router-order').verifyAuthRouterOrder(process.cwd(), sourceFiles);
    }

    // Exit the preflight process before compiling to release its TypeScript
    // program memory. Both children inherit the runner's build process group.
    if (!process.argv.includes('--no-repair')) await run(process.execPath, [__filename, '--prepare-imports']);
    const { sourceState, recordVerifiedBuild } = require('./live-project');
    const before = sourceState(process.cwd());
    if (before.sourceFiles.includes('src/integrations/bump-auth/AuthProvider.tsx')) {
        process.exitCode = await run(process.execPath, [__filename, '--check-auth-router'], false, JSON.stringify(before.sourceFiles));
        if (process.exitCode !== 0) return;
    }
    // Always run the real compiler, including when an optional repair fails.
    const manifest = require('node:fs').readFileSync(path.join(process.cwd(), 'package.json'), 'utf8');
    const viteBuild = /\bvite\s+build\b/.test(JSON.parse(manifest).scripts?.build || '');
    const commands = require('./dependency-fingerprint').projectCommands(process.cwd());
    process.exitCode = await run(commands.executable, commands.script('build', viteBuild ? ['--base=./'] : []), commands.shell);
    if (process.exitCode === 0) recordVerifiedBuild(process.cwd(), before);
}

if (require.main === module) {
    verifyProjectBuild().catch((error) => {
        console.error(`${path.basename(__filename)}: ${error.message}`);
        process.exitCode = 1;
    });
}
