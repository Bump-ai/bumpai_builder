// File: server/agent/mobile-agent.js
const express = require('express');
const { spawn, exec } = require('child_process');
const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');
const { createProxyMiddleware } = require('http-proxy-middleware');
const cors = require('cors');

const app = express();
const AGENT_PORT = 3000;
const METRO_PORT = 8081;

const MOBILE_DIR = '/app';
const TEMPLATE_DIR = '/templates/expo-app'; 

let logs = [];
let metroProcess = null;
// Store webUrl globally so we can use it during auto-sequences
let cachedWebUrl = null;
let runningWebUrl = null; // To track if the URL changed while running

const log = (msg) => {
    const timestamp = new Date().toISOString();
    const entry = `[${timestamp}] [MobileAgent] ${msg}`;
    console.log(entry);
    logs.push(entry);
    if (logs.length > 100) logs.shift();
};

const debug = (msg) => {
    console.log(`[MobileAgent][DEBUG] ${msg}`);
};

// --- INITIALIZATION ---
let currentStatus = 'IDLE';

const setStatus = (newStatus) => {
    if (currentStatus !== newStatus) {
        log(`🚦 Status Change: ${currentStatus} -> ${newStatus}`);
        currentStatus = newStatus;
    }
};

log(`🚀 BOOTUP.`);
log(`   -> Initial Status: ${currentStatus}`);

const INTERNAL_SECRET = process.env.AGENT_SECRET;
if (!INTERNAL_SECRET) {
    console.error("❌ FATAL: AGENT_SECRET not set.");
    process.exit(1);
}

app.use(express.json());
app.use(cors());

// 4. PROCESS HELPERS
const killProcessTree = (proc, description) => {
    return new Promise((resolve) => {
        if (!proc) return resolve();
        log(`Killing ${description} (PID: ${proc.pid})...`);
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
        // Use pkill to forcefully remove any lingering node/expo processes
        try {
            exec(`pkill -9 -f expo || true`, () => {
                setTimeout(resolve, 200);
            });
        } catch (e) {
            log(`⚠️ aggressivelyClearPort error (ignored): ${e.message}`);
            resolve();
        }
    });
};

const printProcesses = (label) => {
    return new Promise((resolve) => {
        try {
            exec('ps aux | grep -i "expo\\|metro" || true', (err, stdout) => {
                if (err) log(`⚠️ printProcesses error: ${err.message}`);
                log(`--- Processes ${label} ---\n${stdout || 'None'}`);
                resolve();
            });
        } catch (e) {
            log(`⚠️ printProcesses crash (ignored): ${e.message}`);
            resolve();
        }
    });
};

const stopMetro = async () => {
    log(`🛑 Request to stop Metro received. Active process tracking: ${!!metroProcess}`);
    await printProcesses('BEFORE STOP');
    
    if (!metroProcess) {
        await aggressivelyClearPort();
        return { status: 'not_running' };
    }
    
    await killProcessTree(metroProcess, "Metro");
    await aggressivelyClearPort();
    
    await printProcesses('AFTER STOP');
    metroProcess = null;
    return { status: 'stopped' };
};

// ==========================================
// SETUP LOGIC
// ==========================================
async function runSetup() {
    log(`➡️ runSetup() triggered.`);

    // In the new GCS/Ephemeral architecture, node_modules and code are 
    // already placed in /app by the Init Container and start-agent.sh.
    // We just need to ensure the Expo .env is set.

    try {
        if (cachedWebUrl) {
            log(`📝 Writing .env with EXPO_PUBLIC_WEB_URL=${cachedWebUrl}`);
            await fs.mkdir(MOBILE_DIR, { recursive: true });
            await fs.writeFile(path.join(MOBILE_DIR, '.env'), `EXPO_PUBLIC_WEB_URL=${cachedWebUrl}`);
        }

        log("✅ Mobile environment ready.");
        return true;

    } catch (error) {
        setStatus('ERROR');
        log(`❌ Setup Failed: ${error.message}`);
        return false;
    }
}

// ==========================================
// RUNTIME LOGIC
// ==========================================
async function startMetro(metroUrl, attemptedAutoFix = false) {
    log(`➡️ startMetro() triggered. AutoFix attempted: ${attemptedAutoFix}`);

    if (metroProcess) {
        if (cachedWebUrl && cachedWebUrl !== runningWebUrl) {
            log(`🔄 Vite URL changed (${runningWebUrl} -> ${cachedWebUrl}). Restarting Metro...`);
            await stopMetro();
        } else {
            log("⚠️ Metro already running with current URL.");
            setStatus('READY');
            return; // EXIT EARLY IF ALREADY RUNNING
        }
    } else if (runningWebUrl) {
        // Only aggressively clear if we think Metro was running previously 
        // (e.g. tracking process was lost, but it's not a fresh boot)
        await aggressivelyClearPort();
    }
    
    setStatus('STARTING_METRO');
    log(`🚀 Spawning Metro...`);
    runningWebUrl = cachedWebUrl;

    const envVars = { ...process.env, FORCE_COLOR: 'true' };
    if (metroUrl) envVars.EXPO_PACKAGER_PROXY_URL = metroUrl;

    log(`🏃 Spawning process: npx expo start --port ${METRO_PORT} --host lan in ${MOBILE_DIR}`);
    metroProcess = spawn('npx', ['expo', 'start', '--port', METRO_PORT.toString(), '--host', 'lan'], {
        cwd: MOBILE_DIR,
        shell: true,
        detached: true,
        env: envVars
    });

    if (!metroProcess || !metroProcess.pid) {
        log(`❌ Failed to spawn Metro process.`);
        setStatus('ERROR');
        return;
    }
    
    log(`✅ Metro process spawned with PID: ${metroProcess.pid}`);
    
    // Safely print active processes 5 seconds after spawn
    setTimeout(async () => {
        await printProcesses('AFTER METRO SPAWN').catch(e => log(`⚠️ print process timeout error: ${e.message}`));
    }, 5000);

    metroProcess.stdout.on('data', (d) => log(`[Metro] ${d.toString().trim()}`));
    
    metroProcess.stderr.on('data', (d) => {
        const output = d.toString();
        log(`[MetroErr] ${output.trim()}`);

        // 🚑 SMART CHECK: Detect Version Mismatch
        if (!attemptedAutoFix && output.includes("The following packages should be updated")) {
            log("🚨 Version mismatch detected! Initiating Auto-Fix...");

            // 1. Kill Metro immediately using robust process teardown
            stopMetro().then(() => {
                // 2. Set Status to INSTALLING so UI keeps polling
                setStatus('INSTALLING');

                // 3. Run Fix
                log("🛠️ Running 'npx expo install --fix'...");
                const fixProcess = spawn('npx', ['expo', 'install', '--fix'], {
                    cwd: MOBILE_DIR,
                    shell: true,
                    env: { ...process.env, FORCE_COLOR: 'true' }
                });

                fixProcess.stdout.on('data', d => log(`[AutoFix] ${d.toString().trim()}`));
                fixProcess.stderr.on('data', d => log(`[AutoFixErr] ${d.toString().trim()}`));

                fixProcess.on('close', (code) => {
                    if (code === 0) {
                        log("✅ Auto-Fix Complete. Restarting Metro...");
                        startMetro(metroUrl, true);
                    } else {
                        log("❌ Auto-Fix Failed. Restarting Metro anyway...");
                        startMetro(metroUrl, true);
                    }
                });
            });
            return; // Prevent running the old block below
        }

    });

    metroProcess.on('close', (code) => {
        // Only handle close if we didn't manually kill it for auto-fix/restart
        if (metroProcess) { 
            log(`⚠️ Metro process died unexpectedly. Exit Code: ${code}`);
            metroProcess = null;
            if (currentStatus !== 'INSTALLING') {
                setStatus('IDLE'); 
            }
        } else {
            log(`ℹ️ Metro process closed (Expected, manually killed). Exit Code: ${code}`);
        }
    });
    
    metroProcess.on('error', (err) => {
        log(`❌ Metro process error: ${err.message}`);
    });
    
    // Assume success after a few seconds if process didn't die
    setTimeout(() => {
        if (metroProcess && currentStatus !== 'INSTALLING') {
            setStatus('READY');
            log("✅ Metro is RUNNING on port 8081.");
        }
    }, 5000);
}

// ==========================================
// ROUTES
// ==========================================

app.get('/_agent/health', (req, res) => {
    res.json({ 
        status: 'ok', 
        mode: 'mobile', 
        internalStatus: currentStatus,
        hasProcess: !!metroProcess,
        pid: metroProcess ? metroProcess.pid : null
    });
});

app.post('/_agent/setup', (req, res) => {
    const secret = req.headers['x-agent-secret'];
    if (secret !== INTERNAL_SECRET) {
        log(`❌ Auth Failed. Expected: ${INTERNAL_SECRET?.substring(0,4)}... Received: ${secret?.substring(0,4)}...`);
        return res.status(403).json({ error: 'Forbidden' });
    }
    
    if (currentStatus !== 'INSTALLING') {
        runSetup(); 
        res.json({ success: true, message: 'Setup started' });
    } else {
        res.json({ success: true, message: 'Busy' });
    }
});

app.post('/_agent/start', (req, res) => {
    const secret = req.headers['x-agent-secret'];
    if (secret !== INTERNAL_SECRET) {
        log(`❌ Auth Failed. Expected: ${INTERNAL_SECRET?.substring(0,4)}... Received: ${secret?.substring(0,4)}...`);
        return res.status(403).json({ error: 'Forbidden' });
    }
    
    const { webUrl, metroUrl } = req.body;
    if (webUrl) cachedWebUrl = webUrl;

    // 1. AUTO-SETUP: Ensure .env is written before starting
    log("🔄 Auto-Setup: Writing .env...");
    
    // We can respond immediately to keep UI fast
    res.json({ success: true, status: 'booting' });

    runSetup().then((success) => {
        if (success) {
            // Always call startMetro. It will restart if the URL changed, 
            // or do nothing if it's already running with the correct URL.
            startMetro(metroUrl);
        }
    });
});

app.get('/_agent/status', (req, res) => {
    const secret = req.headers['x-agent-secret'];
    if (secret !== INTERNAL_SECRET) return res.status(403).json({ error: 'Forbidden' });
    res.json({ status: currentStatus, logs: logs.slice(-20) });
});

const metroProxy = createProxyMiddleware({
    target: `http://localhost:${METRO_PORT}`,
    changeOrigin: true,
    ws: true,
    logLevel: 'silent',
    onError: (err, req, res) => {
        if (!res.headersSent) res.status(502).send(`Metro not ready. Status: ${currentStatus}`);
    }
});

app.use('/', (req, res, next) => {
    if (req.path.startsWith('/_agent')) return next();
    if (currentStatus === 'READY' || currentStatus === 'STARTING_METRO') {
        return metroProxy(req, res, next);
    }
    res.status(503).json({ error: 'Not Ready', status: currentStatus });
});

const server = app.listen(AGENT_PORT, () => {
    log(`🛡️ Mobile Agent listening on port ${AGENT_PORT}`);
});

const shutdown = async () => {
    if (metroProcess) await stopMetro();
    server.close();
    process.exit(0);
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
