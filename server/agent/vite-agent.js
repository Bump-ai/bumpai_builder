// File: server/agent/vite-agent.js
const express = require('express');
const { spawn, exec, execFile } = require('child_process');
const fs = require('fs/promises');
const fsSync = require('fs'); 
const path = require('path');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const httpProxy = require('http-proxy');
const { dependencyFingerprint, projectCommands } = require('./dependency-fingerprint');
const { sourceState, readReceipt, recordVerifiedBuild, saveSourceFile } = require('./live-project');
const { createPreviewUpdates } = require('./preview-updates');
const { waitForScreenshotReady } = require('./screenshot-readiness');
const { installLocalSupabaseRouting } = require('./local-supabase-routing');
const { installLocalAppAuthRouting } = require('./local-app-auth-routing');
const { handleViteProxyError } = require('./vite-proxy-error');
const { sendLoadingPage } = require('./preview-loading-page');
const { previewInteractionsPath, previewInteractionsHtml } = require('./preview-interactions-html');
const {
  buildUserProcessEnv,
  createAgentAuthMiddleware,
  createGatewayAuthMiddleware,
  resolvePathWithin,
  validateRestoreUrl,
} = require('./security');

const app = express();
// Knative owns PORT for the ingress container. The internal agent sidecar uses
// a distinct variable so its loopback port is deterministic and admissible.
const PORT = Number(process.env.AGENT_INTERNAL_PORT || process.env.PORT || 3000);
const VITE_PORT = 5173;
const WORK_DIR = '/app';
// ✅ REMOVED: TEMPLATE_DIR (No longer needed here)

// --- STATE ---
let viteProcess = null;
let currentBuildProcess = null;
let isShuttingDown = false;
const BOOT_ID = require('crypto').randomUUID();
const HMR_CONTROL_FILE = `/tmp/bump-hmr-${BOOT_ID}.json`;
const previewUpdates = createPreviewUpdates(HMR_CONTROL_FILE);

// 1. SECURITY
const TRUSTED_GATEWAY_MODE = process.env.AGENT_TRUSTED_GATEWAY === 'loopback-v1';
const INTERNAL_SECRET = process.env.AGENT_SECRET;
const GATEWAY_PUBLIC_KEY = process.env.AGENT_GATEWAY_PUBLIC_KEY;
if (TRUSTED_GATEWAY_MODE && !GATEWAY_PUBLIC_KEY) {
  console.error('❌ FATAL: AGENT_GATEWAY_PUBLIC_KEY is required in trusted gateway mode. Exiting.');
  process.exit(1);
}
if (!TRUSTED_GATEWAY_MODE && !INTERNAL_SECRET) {
  console.error("❌ FATAL: AGENT_SECRET not set and trusted gateway mode is disabled. Exiting.");
  process.exit(1);
}
const RUNNER_ID = process.env.RUNNER_ID || '';
const RUNNER_LEASE_VERSION = process.env.RUNNER_LEASE_VERSION || '';
const INITIAL_RUNNER_PROJECT_ID = process.env.RUNNER_PROJECT_ID || '';
const STARTED_AS_WARM_RUNNER = !INITIAL_RUNNER_PROJECT_ID;
let currentProjectId = INITIAL_RUNNER_PROJECT_ID;
const RUNNER_RESTORE_BUCKET = process.env.RUNNER_RESTORE_BUCKET || '';
const MAX_RESTORE_BYTES = Number(process.env.RUNNER_MAX_RESTORE_BYTES || 256 * 1024 * 1024);

// 2. AUTH MIDDLEWARE. Authenticate control requests before parsing their body
// so an untrusted process cannot spend the agent's JSON memory budget directly.
// Express removes the /_agent mount prefix before this middleware runs. The
// shared helper therefore authenticates every mounted control route directly.
app.get('/healthz', (req, res) => res.json({ status: 'ok' }));
if (TRUSTED_GATEWAY_MODE) {
  app.use('/_agent', createGatewayAuthMiddleware({
    publicKey: GATEWAY_PUBLIC_KEY,
    runnerId: RUNNER_ID,
    leaseVersion: RUNNER_LEASE_VERSION,
  }));
} else {
  app.use('/_agent', createAgentAuthMiddleware({
    secret: INTERNAL_SECRET,
    runnerId: RUNNER_ID,
    leaseVersion: RUNNER_LEASE_VERSION,
  }));
}

app.use(express.json({ limit: '50mb' }));

// 3. SHUTDOWN GUARD
app.use((req, res, next) => {
    if (isShuttingDown) {
        res.set('Connection', 'close');
        res.status(503).send('Server is shutting down');
    } else {
        next();
    }
});

// 4. PROCESS HELPERS
const killProcessTree = (proc, description) => {
    return new Promise((resolve) => {
        if (!proc) return resolve();
        console.log(`[ViteAgent] Killing ${description} (PID: ${proc.pid})...`);
        try {
            process.kill(-proc.pid, 'SIGKILL');
        } catch (e) {
            try { proc.kill('SIGKILL'); } catch(e2) {}
        }
        
        // Wait a tiny bit to ensure the OS actually reaped the process
        setTimeout(resolve, 500);
    });
};

const aggressivelyClearPort = () => {
    return new Promise((resolve) => {
        // Use pkill instead of fuser as it is more reliably available in Alpine/Node images
        // This force-kills any lingering node processes running vite
        exec(`pkill -9 -f vite || true`, { env: buildUserProcessEnv(process.env) }, () => {
            setTimeout(resolve, 200);
        });
    });
};

const printProcesses = (label) => {
    return new Promise((resolve) => {
        exec('ps aux | grep -i vite', { env: buildUserProcessEnv(process.env) }, (err, stdout) => {
            console.log(`[ViteAgent] --- Processes ${label} ---\n${stdout || 'None'}`);
            resolve();
        });
    });
};

const runProcess = (command, args, options = {}) => new Promise((resolve, reject) => {
    const child = spawn(command, args, {
        cwd: options.cwd || WORK_DIR,
        env: options.env || buildUserProcessEnv(process.env),
        shell: false,
        stdio: options.stdio || ['ignore', 'pipe', 'pipe']
    });
    let stderr = '';
    if (child.stderr) {
        child.stderr.on('data', chunk => {
            stderr += chunk.toString();
            if (stderr.length > 10000) stderr = stderr.slice(-10000);
        });
    }
    child.on('error', reject);
    child.on('close', code => {
        if (code === 0) resolve();
        else reject(new Error(`${command} exited with code ${code}: ${stderr}`));
    });
});

// 5. VITE MANAGEMENT
const startVite = () => {
    if (viteProcess) return { status: 'already_running' };
    
    if (!fsSync.existsSync(path.join(WORK_DIR, 'node_modules'))) {
        return { status: 'error', message: 'node_modules missing' };
    }

    console.log("[ViteAgent] ⚡ Starting Vite...");
    
    // Clean up Vite's cache to prevent weird reloading bugs after restore
    try {
        const cacheDir = path.join(WORK_DIR, 'node_modules', '.vite');
        if (fsSync.existsSync(cacheDir)) {
            fsSync.rmSync(cacheDir, { recursive: true, force: true });
            console.log("[ViteAgent] 🧹 Cleared Vite cache.");
        }
    } catch(e) {
        console.warn("[ViteAgent] ⚠️ Failed to clear Vite cache:", e.message);
    }
    
    const commands = projectCommands(WORK_DIR);
    viteProcess = spawn(commands.executable, commands.script('dev', ['--port', VITE_PORT, '--host', '0.0.0.0']), {
        cwd: WORK_DIR,
        stdio: 'inherit',
        shell: commands.shell,
        detached: true, 
        // The runner container itself is production, but Vite's dev server must
        // run in development mode so @vitejs/plugin-react injects the refresh
        // preamble that matches its transformed component modules.
        env: buildUserProcessEnv(process.env, { FORCE_COLOR: 'true', NODE_ENV: 'development', BUMP_HMR_CONTROL_FILE: HMR_CONTROL_FILE })
    });

    viteProcess.on('close', (code) => {
        console.log(`[ViteAgent] Vite process exited with code ${code}`);
        viteProcess = null;
    });

    return { status: 'started' };
};

const stopVite = async () => {
    console.log(`[ViteAgent] 🛑 Request to stop Vite received. Active process tracking:`, !!viteProcess);
    await printProcesses('BEFORE STOP');
    
    if (!viteProcess) {
        await aggressivelyClearPort();
        return { status: 'not_running' };
    }
    
    await killProcessTree(viteProcess, "Vite");
    await aggressivelyClearPort();
    
    await printProcesses('AFTER STOP');
    viteProcess = null;
    return { status: 'stopped' };
};

const multer = require('multer');

// --- MULTER SETUP ---
const uploadDir = path.join(WORK_DIR, '.bumpai', 'attachments');
if (!fsSync.existsSync(uploadDir)) {
    fsSync.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, uploadDir)
    },
    filename: function (req, file, cb) {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9)
        const ext = path.extname(file.originalname).toLowerCase();
        const baseName = path.basename(file.originalname, ext).replace(/[^a-zA-Z0-9-]/g, '_');
        cb(null, uniqueSuffix + '-' + baseName + ext)
    }
})

const upload = multer({ 
    storage: storage,
    limits: { fileSize: 10 * 1024 * 1024 } // 10MB
});

// ==========================================
// API ROUTES
// ==========================================

// NEW: Handle direct file uploads from the Main App
app.post('/_agent/fs/upload', upload.array('files', 10), (req, res) => {
    try {
        if (!req.files || req.files.length === 0) {
            return res.status(400).json({ error: 'No files uploaded' });
        }
        
        const fileData = req.files.map(f => ({
            originalName: f.originalname,
            filename: f.filename,
            mimeType: f.mimetype,
            path: f.path // This will be /app/.bumpai/attachments/...
        }));
        
        console.log(`[ViteAgent] 📥 Saved ${req.files.length} uploaded files to ${uploadDir}`);
        res.json({ success: true, files: fileData });
    } catch (e) {
        console.error(`[ViteAgent] ❌ Upload Error:`, e);
        res.status(500).json({ error: e.message });
    }
});

let isRestoring = false;
const completedRestoreNonces = new Map();

// NEW: Prewarm Existing Project Restore Logic
app.post('/_agent/project/restore', async (req, res) => {
    if (isRestoring) {
        return res.status(409).json({ error: "Agent is already actively restoring a project." });
    }

    isRestoring = true;
    const restoreStartedAt = Date.now();
    try {
        const { downloadUrl, projectId, checkpointGeneration, restoreNonce, expectedChecksum } = req.body;
        if (!downloadUrl) throw new Error("Missing downloadUrl");
        if (typeof projectId !== 'string' || !/^[a-f\d]{24}$/i.test(projectId)) {
            throw new Error('Restore project ID is invalid');
        }
        if (currentProjectId && projectId !== currentProjectId) throw new Error('Restore project fence mismatch');
        if (!currentProjectId) {
            // A warm runner is single-use. Bind the clean filesystem to the
            // first authenticated restore request and never accept a different
            // project in this boot.
            currentProjectId = projectId;
            console.log('[ViteAgent][WarmClaim] Bound the existing warm pod in place', { bootId: BOOT_ID });
        }
        if (typeof checkpointGeneration !== 'string' || !/^\d+$/.test(checkpointGeneration)) {
            throw new Error('Checkpoint generation is invalid');
        }
        if (typeof restoreNonce !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(restoreNonce)) {
            throw new Error('Restore nonce is invalid');
        }
        if (completedRestoreNonces.has(restoreNonce)) {
            return res.json(completedRestoreNonces.get(restoreNonce));
        }
        validateRestoreUrl(downloadUrl, {
            bucket: RUNNER_RESTORE_BUCKET,
            localMode: process.env.BUMP_LOCAL_MODE === 'true',
            localOrigin: process.env.LOCAL_ARTIFACT_ORIGIN,
        });

        console.log(`[ViteAgent] 📥 Prewarm Claimed! Restoring user project...`);

        // 1. Stop Vite if running
        if (viteProcess) {
            await stopVite();
        }

        // 2. Download without placing the signed URL in a shell command,
        // process list, or log. Restore only inside the runner work directory.
        const archivePath = '/tmp/project.tar.gz';
        const response = await fetch(downloadUrl, { redirect: 'error' });
        if (!response.ok || !response.body) {
            throw new Error(`Project archive download failed with status ${response.status}`);
        }
        const declaredLength = Number(response.headers.get('content-length') || 0);
        if (declaredLength > MAX_RESTORE_BYTES) throw new Error('Project archive exceeds restore size limit');
        const hashHeader = response.headers.get('x-goog-hash') || '';
        if (expectedChecksum && hashHeader && !hashHeader.includes(expectedChecksum)) {
            throw new Error('Project archive checksum header mismatch');
        }
        let downloaded = 0;
        const sizeGuard = new Transform({
            transform(chunk, _encoding, callback) {
                downloaded += chunk.length;
                callback(downloaded > MAX_RESTORE_BYTES ? new Error('Project archive exceeds restore size limit') : null, chunk);
            }
        });
        await pipeline(Readable.fromWeb(response.body), sizeGuard, fsSync.createWriteStream(archivePath, { mode: 0o600 }));
        const downloadDurationMs = Date.now() - restoreStartedAt;

        let warmCommands;
        let warmDependencyFingerprint;
        try {
            warmCommands = projectCommands(WORK_DIR);
            warmDependencyFingerprint = dependencyFingerprint(WORK_DIR);
        } catch { /* Rebuild dependencies after an incomplete restore. */ }
        const preservedEntries = new Set(['node_modules', '.git', '.bumpai']);
        const reusedWarmDependencies = fsSync.existsSync(path.join(WORK_DIR, 'node_modules'));
        for (const entry of await fs.readdir(WORK_DIR)) {
            if (!preservedEntries.has(entry)) {
                await fs.rm(path.join(WORK_DIR, entry), { recursive: true, force: true });
            }
        }
        await runProcess('tar', ['-xzf', archivePath, '-C', WORK_DIR]);
        // Fingerprint the archived source before installing dependencies or starting Vite.
        let checkpointSourceRevision;
        try {
            checkpointSourceRevision = sourceState(WORK_DIR).revision;
        } catch {
            console.warn('[ViteAgent] Restored checkpoint source could not be fingerprinted.');
        }
        const restoredCommands = projectCommands(WORK_DIR);
        // The immutable runner image already contains the locked template's
        // node_modules tree. `npm ci` would delete that warm dependency tree
        // before reinstalling it. Reconcile incrementally instead: unchanged
        // packages remain in place and only project dependency differences are
        // fetched. Lifecycle scripts stay disabled because package manifests
        // and archives are user-controlled.
        const dependencyInstallStartedAt = Date.now();
        const restoredDependencyFingerprint = dependencyFingerprint(WORK_DIR);
        const dependencyInstallSkipped = reusedWarmDependencies &&
            warmDependencyFingerprint === restoredDependencyFingerprint;
        if (!dependencyInstallSkipped) {
            const sameManager = Boolean(warmDependencyFingerprint) && warmCommands?.executable === restoredCommands.executable;
            if (!sameManager) await fs.rm(path.join(WORK_DIR, 'node_modules'), { recursive: true, force: true });
            try {
                await runProcess(restoredCommands.executable, restoredCommands.install(sameManager), {
                    cwd: WORK_DIR,
                    env: buildUserProcessEnv(process.env, { BUN_INSTALL_CACHE_DIR: '/tmp/bump-bun-cache' }),
                });
            } catch (error) {
                await fs.rm(path.join(WORK_DIR, 'node_modules'), { recursive: true, force: true });
                throw error;
            }
        }
        const dependencyInstallDurationMs = Date.now() - dependencyInstallStartedAt;
        await fs.rm(archivePath, { force: true });

        const restoreDurationMs = Date.now() - restoreStartedAt;
        console.log('[ViteAgent][RestoreTiming] Project restored', {
            downloadedBytes: downloaded,
            downloadDurationMs,
            dependencyInstallDurationMs,
            dependencyInstallSkipped,
            restoreDurationMs,
            reusedWarmDependencies,
            inPlaceWarmClaim: STARTED_AS_WARM_RUNNER
        });

        console.log(`[ViteAgent] ✅ User project extracted successfully.`);

        // 3. Restart Vite with the new code
        startVite();

        const result = {
            success: true,
            projectId,
            checkpointGeneration,
            checkpointSourceRevision,
            bootId: BOOT_ID,
            timing: {
                downloadDurationMs,
                dependencyInstallDurationMs,
                dependencyInstallSkipped,
                restoreDurationMs,
                reusedWarmDependencies,
                inPlaceWarmClaim: STARTED_AS_WARM_RUNNER
            },
            message: "Project restored and Vite restarted"
        };
        completedRestoreNonces.set(restoreNonce, result);
        res.json(result);
    } catch (e) {
        console.error(`[ViteAgent] ❌ Project Restore Error:`, e);
        res.status(500).json({ error: e.message });
    } finally {
        await fs.rm('/tmp/project.tar.gz', { force: true }).catch(() => {});
        isRestoring = false;
    }
});

app.post('/_agent/fs/write-base64', express.json({ limit: '20mb' }), async (req, res) => {
  try {
    const requestedPath = typeof req.body?.path === 'string' ? req.body.path : '';
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    if (!requestedPath || !content) return res.status(400).json({ error: 'path and content are required' });
    const resolved = resolvePathWithin(WORK_DIR, requestedPath.replace(/^[/\\]+/, ''));
    await fs.mkdir(path.dirname(resolved), { recursive: true });
    await fs.writeFile(resolved, Buffer.from(content, 'base64'));
    return res.json({ success: true, path: resolved });
  } catch (error) {
    console.error('[ViteAgent] Base64 write failed:', error);
    return res.status(400).json({ error: error.message || 'Unable to write file' });
  }
});
app.get('/_agent/health', async (req, res) => {
    const disk = await fs.statfs(WORK_DIR);
    // Linux pids.current includes every thread in the runner container's cgroup.
    // Older hosts and some sandbox runtimes do not expose this controller.
    let threadCount = null;
    for (const file of ['/sys/fs/cgroup/pids.current', '/sys/fs/cgroup/pids/pids.current']) {
        try {
            const value = (await fs.readFile(file, 'utf8')).trim();
            if (/^\d+$/.test(value)) threadCount = Number(value);
            break;
        } catch { /* Optional telemetry. */ }
    }
    // Sandboxed runtimes can omit the cgroup PID controller. Each runner has
    // its own PID namespace, so /proc can measure the same container directly.
    if (threadCount === null) {
        try {
            const pids = (await fs.readdir('/proc')).filter(name => /^\d+$/.test(name));
            let total = 0;
            for (const pid of pids) {
                try {
                    const status = await fs.readFile('/proc/' + pid + '/status', 'utf8');
                    const count = /^Threads:\s+(\d+)$/m.exec(status);
                    if (!count) throw new Error('Thread count unavailable');
                    total += Number(count[1]);
                } catch (error) { if (error.code !== 'ENOENT') throw error; }
            }
            if (total > 0) threadCount = total;
        } catch { /* The health check still succeeds without process metrics. */ }
    }
    let templateReady = false;
    try {
        const { lockfile } = projectCommands(WORK_DIR);
        templateReady = fsSync.existsSync(path.join(WORK_DIR, lockfile));
    } catch { /* An incomplete project is not ready. */ }
    res.json({
        status: 'ok',
        vite: viteProcess ? 'running' : 'stopped',
        threadCount,
        runnerId: RUNNER_ID || undefined,
        leaseVersion: RUNNER_LEASE_VERSION || undefined,
        projectId: currentProjectId || undefined,
        bootId: BOOT_ID,
        agentVersion: process.env.AGENT_VERSION || 'unversioned',
        imageDigest: process.env.RUNNER_IMAGE_DIGEST || undefined,
        templateVersion: process.env.RUNNER_TEMPLATE_VERSION || undefined,
        templateDigest: process.env.RUNNER_TEMPLATE_DIGEST || undefined,
        filesystem: {
            templateReady,
            freeDiskBytes: disk.bavail * disk.bsize
        }
    });
});

// NEW: Binary Download Endpoint (For Checkpoints)
app.get('/_agent/download', async (req, res) => {
    try {
        const { path: relPath } = req.query;
        if (!relPath) throw new Error("Path required");

        // Allow downloads from /app (User Code) or /tmp (Tarballs)
        const isTmp = relPath === '/tmp' || relPath.startsWith('/tmp/');
        const workDir = isTmp ? '/tmp' : WORK_DIR;
        const safePath = isTmp ? relPath.replace(/^\/tmp\/?/, '') : relPath.replace(/^\//, '');
        const fullPath = resolvePathWithin(workDir, safePath);

        if (!fsSync.existsSync(fullPath)) {
            return res.status(404).send("File not found");
        }

        // Stream the file back to the Main App
        res.download(fullPath);
    } catch (e) {
        console.error(`[ViteAgent] Download Error: ${e.message}`);
        res.status(500).send(e.message);
    }
});

app.post('/_agent/vite/start', (req, res) => res.json(startVite()));
app.post('/_agent/preview/batch', (req, res) => {
    try {
        const { action, id } = req.body || {};
        if (!['begin', 'end', 'flush'].includes(action) ||
            (action !== 'flush' && (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(id)))) {
            return res.status(400).json({ error: 'Invalid preview update batch' });
        }
        return res.json(previewUpdates[action](id));
    } catch { return res.status(503).json({ error: 'Preview update coordination is unavailable' }); }
});
app.post('/_agent/vite/stop', async (req, res) => {
    const result = await stopVite();
    res.json(result);
});

app.post('/_agent/fs/read', async (req, res) => {
    try {
        const { path: relPath, encoding } = req.body;
        if (!relPath) throw new Error("Path required");
        const fullPath = resolvePathWithin(WORK_DIR, relPath);
        
        if (encoding === 'base64') {
            const buffer = await fs.readFile(fullPath);
            res.json({ content: buffer.toString('base64') });
        } else {
            const content = await fs.readFile(fullPath, 'utf-8');
            res.json({ content });
        }
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/_agent/fs/write', async (req, res) => {
    try {
        const { path: relPath, content } = req.body;
        if (!relPath) throw new Error("Path required");
        const fullPath = resolvePathWithin(WORK_DIR, relPath);
        await fs.mkdir(path.dirname(fullPath), { recursive: true });
        await fs.writeFile(fullPath, content, 'utf-8');
        res.json({ success: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/_agent/fs/save', (req, res) => {
    try {
        const result = saveSourceFile(WORK_DIR, req.body || {});
        if (result.status === 200) {
            try { previewUpdates.flush(); }
            catch { console.warn('[ViteAgent] Source saved; preview coordination will recover automatically.'); }
        }
        res.status(result.status).json(result);
    } catch (error) { res.status(error.code === 'ENOENT' ? 404 : 400).json({ error: 'This source file cannot be edited.' }); }
});

app.post('/_agent/source/state', (_req, res) => {
    try { const { revision, buildInputs } = sourceState(WORK_DIR); res.json({ revision, buildInputs }); }
    catch (error) { res.status(400).json({ error: error.message }); }
});

let liveCheck;
let lastLiveCheck;
app.post('/_agent/build/live', async (_req, res) => {
    try {
        const { revision, buildInputs } = sourceState(WORK_DIR);
        if (lastLiveCheck?.revision === revision && !lastLiveCheck.unavailable) return res.json({ ...lastLiveCheck, fullBuildRequired: readReceipt(WORK_DIR)?.buildInputs !== buildInputs });
        if (!liveCheck) liveCheck = new Promise((resolve, reject) => {
            execFile(process.execPath, [path.join(__dirname, 'live-project.js'), '--check', WORK_DIR], {
                cwd: WORK_DIR, env: buildUserProcessEnv(process.env), timeout: 30000, maxBuffer: 256 * 1024,
            }, (error, output) => {
                if (error) return reject(error);
                try { resolve(JSON.parse(output)); } catch (parseError) { reject(parseError); }
            });
        }).finally(() => { liveCheck = null; });
        lastLiveCheck = await liveCheck;
        res.json(lastLiveCheck);
    } catch { res.json({ success: false, unavailable: true, errors: ['Live preview checks are temporarily unavailable.'] }); }
});

app.post('/_agent/fs/list', async (req, res) => {
    try {
        const { path: relPath, recursive } = req.body;
        const fullPath = resolvePathWithin(WORK_DIR, relPath || '.');

        const getFiles = async (dir) => {
            const dirents = await fs.readdir(dir, { withFileTypes: true });
            const files = await Promise.all(dirents.map((dirent) => {
                const res = path.resolve(dir, dirent.name);
                if (dirent.isDirectory()) {
                    if (dirent.name === 'node_modules' || dirent.name === '.git' || dirent.name === '.bumpai') return []; 
                    return recursive ? getFiles(res) : [path.relative(WORK_DIR, res) + '/'];
                } else {
                    return path.relative(WORK_DIR, res);
                }
            }));
            return Array.prototype.concat(...files);
        };

        const files = await getFiles(fullPath);
        res.json({ files });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/_agent/fs/tree', async (req, res) => {
    try {
        const { path: relPath } = req.body;
        const fullPath = resolvePathWithin(WORK_DIR, relPath || '.');

        const getFileTree = async (currentPath, rootPath, retryCount = 0) => {
            try {
                const entries = await fs.readdir(currentPath, { withFileTypes: true });
                if (entries.length === 0 && retryCount === 0) {
                    await new Promise(resolve => setTimeout(resolve, 300));
                    return getFileTree(currentPath, rootPath, 1);
                }

                const results = await Promise.all(entries.map(async (entry) => {
                    const resPath = path.resolve(currentPath, entry.name);
                    const relativePath = path.relative(rootPath, resPath);

                    if (entry.isDirectory()) {
                        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.next' || entry.name === '.bumpai') return null;
                        return {
                            name: entry.name,
                            path: relativePath,
                            type: 'directory',
                            children: await getFileTree(resPath, rootPath)
                        };
                    } else {
                        return {
                            name: entry.name,
                            path: relativePath,
                            type: 'file'
                        };
                    }
                }));
                return results.filter(Boolean);
            } catch (error) {
                return [];
            }
        };

        const files = await getFileTree(fullPath, fullPath);
        res.json({ files });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/_agent/exec', async (req, res) => {
    const { command } = req.body;
    console.log(`[ViteAgent] Executing: ${command}`);
    if (!command || typeof command !== 'string') return res.status(400).json({ error: "Invalid command" });

    const commandProcess = spawn(command, [], {
        cwd: WORK_DIR,
        shell: true,
        detached: true,
        env: buildUserProcessEnv(process.env)
    });
    let stdout = '', stderr = '';
    commandProcess.stdout.on('data', data => { stdout = (stdout + data.toString()).slice(-10 * 1024 * 1024); });
    commandProcess.stderr.on('data', data => { stderr = (stderr + data.toString()).slice(-10 * 1024 * 1024); });
    res.once('close', () => { if (!res.writableEnded) void killProcessTree(commandProcess, 'Cancelled command'); });
    commandProcess.on('close', code => {
        if (!res.destroyed && !res.writableEnded) res.json({ success: code === 0, exitCode: code ?? 1, stdout, stderr });
    });
    commandProcess.on('error', error => {
        if (!res.destroyed && !res.writableEnded) res.status(500).json({ error: error.message });
    });
});

app.post('/_agent/build/publish', (req, res) => {
    console.log("[ViteAgent] 🚀 Starting Publish Build...");
    if (currentBuildProcess) return res.status(409).json({ error: 'Another build is already running.' });
    let before;
    try { before = sourceState(WORK_DIR); }
    catch (error) { return res.status(400).json({ error: error.message }); }
    const receipt = readReceipt(WORK_DIR);
    const reusable = receipt?.revision === before.revision && receipt?.buildInputs === before.buildInputs && fsSync.existsSync('/app/dist/index.html');
    
    // Build verification gives Vite a relative base for proxied static artifacts.
    const buildCommand = reusable ? '' : `node ${JSON.stringify(path.join(__dirname, 'verify-project-build.js'))} --no-repair && `;
    const currentPublishProcess = spawn(`${buildCommand}tar -czf /tmp/dist.tar.gz -C /app/dist .`, [], {
        cwd: WORK_DIR,
        shell: true,
        detached: true,
        env: buildUserProcessEnv(process.env, { FORCE_COLOR: 'false', NODE_ENV: 'production' })
    });
    currentBuildProcess = currentPublishProcess;
    res.once('close', () => { if (!res.writableEnded) void killProcessTree(currentPublishProcess, 'Cancelled static build'); });

    let outputBuffer = '';
    const MAX_LOG_SIZE = 10000; 

    const collectOutput = (data) => {
        const chunk = data.toString();
        outputBuffer += chunk;
        if (outputBuffer.length > MAX_LOG_SIZE) outputBuffer = outputBuffer.slice(-MAX_LOG_SIZE);
    };

    currentPublishProcess.stdout.on('data', collectOutput);
    currentPublishProcess.stderr.on('data', collectOutput);

    const timeout = setTimeout(() => {
        console.log("[ViteAgent] Publish build timed out.");
        killProcessTree(currentPublishProcess, "Publish Timeout");
    }, 300000); // 5 minutes max

    currentPublishProcess.on('close', (code) => {
        clearTimeout(timeout);
        currentBuildProcess = null;
        console.log(`[ViteAgent] Publish build finished with code ${code}`);
        if (res.destroyed) return;
        
        // Ensure the file actually exists before saying success
        if (code === 0 && fsSync.existsSync('/tmp/dist.tar.gz')) {
             try {
                 recordVerifiedBuild(WORK_DIR, before);
                 res.json({ success: true, output: outputBuffer, exitCode: code, revision: before.revision, reused: reusable });
             } catch (error) { res.json({ success: false, output: error.message }); }
        } else {
             res.json({ success: false, error: 'Build failed or dist.tar.gz was not created.', output: outputBuffer, exitCode: code });
        }
    });

    currentPublishProcess.on('error', (err) => {
        clearTimeout(timeout);
        currentBuildProcess = null;
        if (res.destroyed) return;
        res.status(500).json({ error: `Failed to spawn publish build: ${err.message}` });
    });
});

app.post('/_agent/build/verify', (req, res) => {
    console.log("[ViteAgent] 🔨 Build Verification...");
    if (currentBuildProcess) return res.status(409).json({ error: 'Another build is already running.' });
    try { sourceState(WORK_DIR); }
    catch (error) { return res.status(400).json({ error: error.message }); }

    // ✅ FIX: Do not stop Vite during build verification so the user can continue
    // to see live HMR updates even while the AI is verifying the build.
    // if (viteProcess) stopVite();

    const args = [path.join(__dirname, 'verify-project-build.js')];
    if (req.body?.repairImports === false) args.push('--no-repair');
    currentBuildProcess = spawn(process.execPath, args, {
        cwd: WORK_DIR,
        shell: false,
        detached: true,
        env: buildUserProcessEnv(process.env, { FORCE_COLOR: '0', NODE_ENV: 'production' })
    });
    const verificationProcess = currentBuildProcess;
    res.once('close', () => { if (!res.writableEnded) void killProcessTree(verificationProcess, 'Cancelled verification'); });

    let outputBuffer = '';
    const MAX_LOG_SIZE = 10000; 

    const collectOutput = (data) => {
        const chunk = data.toString();
        outputBuffer += chunk;
        if (outputBuffer.length > MAX_LOG_SIZE) outputBuffer = outputBuffer.slice(-MAX_LOG_SIZE);
    };

    currentBuildProcess.stdout.on('data', collectOutput);
    currentBuildProcess.stderr.on('data', collectOutput);

    const timeout = setTimeout(() => {
        console.log("[ViteAgent] Build timed out.");
        if (currentBuildProcess) killProcessTree(currentBuildProcess, "Build Timeout");
    }, 300000);

    currentBuildProcess.on('close', (code) => {
        clearTimeout(timeout);
        currentBuildProcess = null;
        console.log(`[ViteAgent] Build finished with code ${code}`);
        if (res.destroyed) return;
        if (code === 0) {
            try {
                const receipt = readReceipt(WORK_DIR);
                const current = sourceState(WORK_DIR);
                if (!receipt || receipt.revision !== current.revision || receipt.buildInputs !== current.buildInputs) throw new Error('Source changed during build verification.');
            }
            catch (error) { return res.json({ success: false, output: error.message }); }
        }
        res.json({ success: code === 0, output: outputBuffer, exitCode: code });
    });

    currentBuildProcess.on('error', (err) => {
        clearTimeout(timeout);
        currentBuildProcess = null;
        if (res.destroyed) return;
        res.status(500).json({ error: `Failed to spawn build: ${err.message}` });
    });
});

app.post('/_agent/build/diagnose', (req, res) => {
    const uiTests=req.body?.uiTests;
    if(uiTests&&(JSON.stringify(uiTests).length>262144||uiTests.version!==1))return res.status(400).json({success:false,errors:['Invalid isolated UI diagnostic contract.'],logs:[]});
    console.log("[ViteAgent] 🩺 Running Runtime Diagnostics...");
    const checkProcess = spawn('node', ['/agent/runtime-check.js',...(uiTests?['--ui-tests']:[])], {
        cwd: WORK_DIR,
        shell: false,
        env: buildUserProcessEnv(process.env)
    });
    res.once('close', () => { if (!res.writableEnded) checkProcess.kill('SIGTERM'); });
    checkProcess.stdin.end(uiTests?JSON.stringify(uiTests):'');

    let output = '';
    let errorOutput = '';

    checkProcess.stdout.on('data', (data) => { output += data.toString(); });
    checkProcess.stderr.on('data', (data) => {
        const message = data.toString();
        errorOutput += message;
        console.error(`[CheckErr] ${message}`);
    });

    checkProcess.on('close', (code) => {
        try {
            const startMarker = '---RESULT_START---';
            const endMarker = '---RESULT_END---';
            const startIndex = output.indexOf(startMarker);
            const endIndex = output.indexOf(endMarker);

            if (startIndex === -1 || endIndex === -1) {
                const errorMsg = [output, errorOutput].filter(Boolean).join('\n').trim() || "Diagnostics script produced no output.";
                throw new Error(errorMsg);
            }

            const jsonStr = output.substring(startIndex + startMarker.length, endIndex).trim();
            const result = JSON.parse(jsonStr);

            res.json({ 
                success: result.errors.length === 0, 
                errors: result.errors,
                logs: result.logs,
                brand: result.brand || null
                ,databaseUi: result.databaseUi || null
            });

        } catch (e) {
            console.error("[ViteAgent] Diagnostic parsing failed:", e);
            const message = e instanceof Error ? e.message : String(e);
            res.status(500).json({
                success: false,
                errors: [`Runtime diagnostics failed: ${message}`],
                logs: [output, errorOutput].filter(Boolean),
            });
        }
    });
});

// ==========================================
// VITE PROXY (Root)
// ==========================================
const viteProxy = httpProxy.createProxyServer({
    target: `http://localhost:${VITE_PORT}`,
    changeOrigin: true,
    ws: true
});
viteProxy.on('error', (_err, _req, res) => {
    handleViteProxyError(res, sendLoadingPage);
});
const isFrameDocument = req => req.method === 'GET' && req.headers['sec-fetch-dest'] === 'iframe';
viteProxy.on('proxyReq', (outgoing, req) => {
    if (isFrameDocument(req)) outgoing.setHeader('accept-encoding', 'identity');
});
viteProxy.on('proxyRes', (upstream, req, res) => {
    if (!isFrameDocument(req)) return;
    const headers = { ...upstream.headers };
    const addBridge = upstream.statusCode === 200 && /^text\/html\b/i.test(headers['content-type'] || '') &&
        (!headers['content-encoding'] || headers['content-encoding'] === 'identity');
    if (addBridge) {
        delete headers['content-length'];
        delete headers.etag;
        headers['cache-control'] = 'private, no-store';
    }
    res.writeHead(upstream.statusCode, headers);
    const streams = addBridge ? [upstream, previewInteractionsHtml(), res] : [upstream, res];
    void pipeline(streams).catch(() => res.destroy());
});

app.get(previewInteractionsPath, (_req, res) => {
    res.set('Cache-Control', 'private, no-store').sendFile(path.join(__dirname, 'preview-interactions.js'));
});

app.use('/', (req, res, next) => {
    if (req.path.startsWith('/_agent')) return next();

    if (viteProcess) {
        return viteProxy.web(req, res, { selfHandleResponse: isFrameDocument(req) });
    } else {
        sendLoadingPage(res);
    }
});

app.post('/_agent/git/check-changes', async (req, res) => {
    try {
        console.log("[ViteAgent] 🔍 Checking for Git changes...");

        // Check if anything changed (excluding prompts folder just in case)
        exec('git status --porcelain', { cwd: WORK_DIR, env: buildUserProcessEnv(process.env) }, (error, stdout) => {
            if (error) {
                console.error('[ViteAgent] Git status failed:', error);
                return res.status(500).json({ error: error.message });
            }

            const hasChanges = stdout.trim().length > 0;

            if (hasChanges) {
                console.log("[ViteAgent] 📝 Changes detected. Committing...");
                exec('git add . && git commit -m "AI Checkpoint Update"', {
                    cwd: WORK_DIR,
                    env: buildUserProcessEnv(process.env)
                }, (commitErr) => {
                    if (commitErr) {
                        console.error("[ViteAgent] ❌ Commit failed:", commitErr);
                        return res.status(500).json({ error: commitErr.message });
                    }
                    console.log("[ViteAgent] ✅ Changes committed successfully.");
                    return res.json({ hasChanges: true });
                });
            } else {
                console.log("[ViteAgent] 🤷 No changes detected. Skipping commit.");
                return res.json({ hasChanges: false });
            }
        });
    } catch (e) {
        console.error("[ViteAgent] Git Check Error:", e);
        res.status(500).json({ error: e.message });
    }
});

// ==========================================
// SCREENSHOT CAPTURE (Uses Playwright in the pod)
// ==========================================
let previewInspectionActive = false;
app.post('/_agent/preview/inspect', async (req, res) => {
    const { inspectPreview, validInspection } = require('./inspect-preview');
    if (!req.body || !validInspection(req.body)) return res.status(400).json({ error: 'Invalid preview route or viewport.' });
    if (previewInspectionActive) return res.status(429).json({ error: 'A preview capture is already running.' });
    previewInspectionActive = true;
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    try {
        res.json(await inspectPreview(req.body, AbortSignal.any([controller.signal, AbortSignal.timeout(35000)])));
    } catch {
        if (!res.destroyed) res.status(422).json({ error: 'The preview did not become ready for a screenshot.' });
    } finally { previewInspectionActive = false; }
});

app.post('/_agent/screenshot', async (req, res) => {
    let browser;
    try {
        console.log("[ViteAgent] 📸 Capturing screenshot...");

        const { chromium } = await import('playwright');
        browser = await chromium.launch({
            headless: true,
            args: ['--no-sandbox', '--disable-setuid-sandbox']
        });

        const page = await browser.newPage({
            viewport: { width: 1280, height: 800 }
        });
        await installLocalSupabaseRouting(page);
        await installLocalAppAuthRouting(page);

        // Navigate to the local Vite dev server
        await page.goto('http://localhost:5173', {
            waitUntil: 'networkidle',
            timeout: 30000
        });

        // networkidle only describes network activity. React can still be showing
        // its initial solid shell while effects, lazy modules, fonts, or images mount.
        const readiness = await waitForScreenshotReady(page);
        console.log(`[ViteAgent] Screenshot-ready after ${readiness.waitedMs}ms ` +
            `(text=${readiness.textLength}, visible=${readiness.visibleElementCount}, media=${readiness.renderedMediaCount})`);

        // Take screenshot
        const screenshotPath = '/tmp/screenshot.jpg';
        await page.screenshot({
            path: screenshotPath,
            fullPage: false,
            type: 'jpeg',
            quality: 80
        });

        console.log(`[ViteAgent] ✅ Screenshot saved to ${screenshotPath}`);
        res.json({ success: true, path: screenshotPath });

    } catch (e) {
        console.error("[ViteAgent] ❌ Screenshot failed:", e.message);
        res.status(500).json({ success: false, error: e.message });
    } finally {
        if (browser) await browser.close().catch(() => {});
    }
});

// ==========================================
// STARTUP
// ==========================================
const server = app.listen(PORT, () => {
    console.log(`🛡️ Vite Agent listening on port ${PORT}`);

    // ✅ FIX: Always start Vite immediately when the pod boots. 
    // This ensures the preview is always available, even on fresh projects 
    // before the AI runs its first build command.
    console.log("[ViteAgent] 🚀 Auto-starting Vite...");
    startVite();
});
server.on('upgrade', (req, socket, head) => {
    if (!viteProcess || (req.url || '').startsWith('/_agent')) {
        socket.destroy();
        return;
    }
    viteProxy.ws(req, socket, head);
});

const sockets = new Set();
server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
});

function gracefulShutdown(signal) {
    if (isShuttingDown) return;
    isShuttingDown = true;
    if (viteProcess) stopVite();
    if (currentBuildProcess) killProcessTree(currentBuildProcess, "Active Build");
    server.close(() => process.exit(0));
    sockets.forEach(s => s.destroy());
    setTimeout(() => process.exit(1), 3000);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
