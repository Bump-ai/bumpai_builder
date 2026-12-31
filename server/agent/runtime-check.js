// File: server/agent/runtime-check.js
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const net = require('net');
const { installLocalSupabaseRouting } = require('./local-supabase-routing');
const { installLocalAppAuthRouting } = require('./local-app-auth-routing');
const { createRuntimeDiagnostics } = require('./runtime-diagnostics');
const { createRuntimeImageCheck } = require('./runtime-images');
const { createRuntimeFaviconCheck } = require('./runtime-favicon');
const { createRuntimeBrandProbe } = require('./runtime-brand');
const { runDatabaseUiJourneys } = require('./database-ui-journeys');

const PROJECT_PATH = '/app';
const CHECK_PORT = 5174; // Use a different port than the main dev server (5173)
const URL = `http://127.0.0.1:${CHECK_PORT}`;

async function checkPortAvailable(port) {
    return new Promise((resolve) => {
        const server = net.createServer();
        server.once('error', () => resolve(false));
        server.once('listening', () => {
            server.close(() => resolve(true));
        });
        server.listen(port, '127.0.0.1');
    });
}

async function stopPreviewServer(previewProcess) {
    if (!previewProcess?.pid) return;
    // The preview is a detached process group, independent of the agent and
    // the user's dev server. Clean up Vite and its esbuild children together.
    try {
        process.kill(-previewProcess.pid, 'SIGTERM');
    } catch (error) {
        if (error.code === 'ESRCH') return;
        throw error;
    }
    let timer;
    try {
        await Promise.race([
            new Promise(resolve => {
                if (previewProcess.exitCode !== null || previewProcess.signalCode !== null) return resolve();
                previewProcess.once('close', resolve);
            }),
            new Promise(resolve => { timer = setTimeout(resolve, 1500); })
        ]);
    } finally {
        clearTimeout(timer);
        try { process.kill(-previewProcess.pid, 'SIGKILL'); }
        catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
}

async function startPreviewServer() {
    console.log(`[RuntimeCheck] Starting Vite Preview on port ${CHECK_PORT}...`);
    
    // We use 'vite preview' because it tests the BUILT production code, 
    // which is more accurate for catching deployment errors than 'dev'.
    const previewProcess = spawn(process.execPath, [
        path.join(PROJECT_PATH, 'node_modules/vite/bin/vite.js'),
        'preview', '--port', CHECK_PORT.toString(), '--host', '127.0.0.1', '--strictPort'
    ], {
        cwd: PROJECT_PATH,
        shell: false,
        detached: true,
        env: { ...process.env, FORCE_COLOR: '0' },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    let spawnError;
    const collectOutput = (data) => { output = (output + data.toString()).slice(-4000); };
    previewProcess.stdout.on('data', collectOutput);
    previewProcess.stderr.on('data', collectOutput);
    previewProcess.once('error', (error) => { spawnError = error; });
    try {
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
            if (spawnError) throw spawnError;
            if (previewProcess.exitCode !== null || previewProcess.signalCode !== null) {
                throw new Error(`Preview server exited before readiness: ${output.trim() || previewProcess.exitCode}`);
            }
            try {
                const response = await fetch(URL, { method: 'HEAD', signal: AbortSignal.timeout(1000) });
                if (response.ok) return previewProcess;
            } catch { /* Wait until the new Vite process accepts HTTP requests. */ }
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        throw new Error(`Timeout waiting for preview server${output.trim() ? `: ${output.trim()}` : ''}`);
    } catch (error) {
        await stopPreviewServer(previewProcess);
        throw error;
    }
}

async function runBrowserCheck(uiTests) {
    console.log('[RuntimeCheck] Launching Browser...');
    const browser = await chromium.launch({ 
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox'] // Required for Docker
    });
    
    const page = await browser.newPage();
    await installLocalSupabaseRouting(page);
    await installLocalAppAuthRouting(page);
    const imageCheck = await createRuntimeImageCheck(page);
    const diagnostics = createRuntimeDiagnostics(page);
    let result;
    let brand = null;
    let databaseUi = null;

    try {
        await page.goto(URL, { waitUntil: 'networkidle', timeout: 5000 });
        const imageResult = await imageCheck.check();
        for (const error of imageResult.errors) diagnostics.addError(error);
        const faviconResult = await createRuntimeFaviconCheck(page).check();
        for (const error of faviconResult.errors) diagnostics.addError(error);
        // Presentation only: a missing brand colour never fails a build.
        brand = await createRuntimeBrandProbe(page).read();
        
        // Take a screenshot for debugging (optional, stored in /app/.bumpai)
        // await page.screenshot({ path: path.join(PROJECT_PATH, '.bumpai', 'error-screenshot.png') });

        // Basic check: Did the root element render?
        const rootContent = await page.$eval('#root', el => el.innerHTML).catch(() => '');
        if (!rootContent || rootContent.trim() === '') {
            // Only flag as error if there are no other specific errors, otherwise it's redundant
            if (diagnostics.result().errors.length === 0) {
                diagnostics.addError("White Screen Detected: #root element is empty.");
            }
        }
        if(uiTests){databaseUi=await runDatabaseUiJourneys(browser,uiTests,URL);for(const error of databaseUi.errors)diagnostics.addError(`Database UI journey failed: ${error}`);}

    } catch (e) {
        diagnostics.addError(`Navigation failed: ${e.message}`);
    } finally {
        // Closing the diagnostic browser aborts outstanding requests itself;
        // those teardown events must not be attributed to the app under test.
        result = diagnostics.result();
        diagnostics.dispose();
        await browser.close();
    }

    return { ...result, brand, databaseUi };
}

(async () => {
    let serverProc = null;
    try {
        // 1. Ensure port is free
        const isFree = await checkPortAvailable(CHECK_PORT);
        if (!isFree) {
            throw new Error(`Preview port ${CHECK_PORT} is already in use`);
        }

        // 2. Start Server
        serverProc = await startPreviewServer();

        // 3. Run Check
        let uiTests;
        if(process.argv.includes('--ui-tests')){let input='';for await(const chunk of process.stdin){input+=chunk;if(input.length>262144)throw Error('UI contract input exceeds its bound.');}uiTests=JSON.parse(input);}
        const result = await runBrowserCheck(uiTests);

        // 4. Output JSON for Agent Server
        console.log('---RESULT_START---');
        console.log(JSON.stringify(result));
        console.log('---RESULT_END---');

    } catch (error) {
        console.log('---RESULT_START---');
        console.log(JSON.stringify({ errors: [error.message], logs: [], brand: null }));
        console.log('---RESULT_END---');
    } finally {
        if (serverProc) {
            await stopPreviewServer(serverProc);
        }
        process.exit(0);
    }
})();
