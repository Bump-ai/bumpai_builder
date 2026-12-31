// File: server/controllers/mobileController.ts
import { Request, Response } from 'express';
import { mobileServerManager } from '../services/MobileServerManager.js';
import { viteServerManager } from '../services/vite/ViteServerManager.js';

const IS_CLOUD = process.env.NODE_ENV === 'production';
const DEV_DOMAIN = process.env.DEV_SERVER_DOMAIN || '';

const rejectWhenRunnerV2Enabled = (res: Response): boolean => {
    if (process.env.RUNNER_POOL_V2 !== 'true') return false;
    res.status(409).json({
        error: 'Mobile runtime allocation is disabled while Runner V2 is enabled.',
        code: 'MOBILE_RUNNER_V2_DISABLED'
    });
    return true;
};

const tlog = (msg: string) => console.log(`[${new Date().toISOString()}] [MobileController] ${msg}`);

const getUrls = (aiProjectId: string, activeMobilePodId?: string) => {
    const id = aiProjectId.toLowerCase();
    const publicUrl = IS_CLOUD
        ? (activeMobilePodId ? `https://pw-mobile-${activeMobilePodId.toLowerCase()}.${DEV_DOMAIN}` : `https://metro-${id}.${DEV_DOMAIN}`)
        : `http://localhost:3000`;
    const internalUrl = IS_CLOUD 
        ? (activeMobilePodId ? `http://pw-mobile-${activeMobilePodId.toLowerCase()}.default.svc.cluster.local` : `http://metro-${id}.default.svc.cluster.local`)
        : `http://localhost:3000`;
    return { publicUrl, internalUrl };
};

export const initMobileEnv = async (req: Request, res: Response) => {
  if (rejectWhenRunnerV2Enabled(res)) return;
  const { projectId } = req.params;
  tlog(`🏁 Init Request for Project: ${projectId}`);

  try {
    // @ts-ignore
    const project = req.project;
    const aiProjectId = project.aiProjectId.toString();
    const metadataId = project._id.toString();
    const { internalUrl } = getUrls(aiProjectId, project.activeMobilePodId);

    await mobileServerManager.startServer(aiProjectId, metadataId);
    tlog(`⏳ Sent Start Signal. Waiting for Pod at ${internalUrl}...`);
    
    // Wait for connectivity
    let isReachable = false;
    for (let i = 0; i < 30; i++) {
        try {
            const controller = new AbortController();
            setTimeout(() => controller.abort(), 1500); 
            if (!IS_CLOUD) { isReachable = true; break; }
            const r = await fetch(`${internalUrl}/_agent/health`, { signal: controller.signal });
            if (r.ok) { isReachable = true; break; }
        } catch (e) { }
        await new Promise(r => setTimeout(r, 2000));
    }

    if (!isReachable && IS_CLOUD) throw new Error("Timeout: Mobile Pod did not wake up.");

    tlog(`🔨 Triggering /setup on Agent...`);
    await mobileServerManager.triggerSetup(aiProjectId);
    
    res.json({ success: true, status: 'installing' });

  } catch (error: any) {
    tlog(`💥 Init Error: ${error.message}`);
    res.status(500).json({ error: error.message });
  }
};

export const startMobileEnv = async (req: Request, res: Response) => {
  if (rejectWhenRunnerV2Enabled(res)) return;
  const { projectId } = req.params;
  tlog(`▶️ Start Metro Request: ${projectId}`);

  try {
    // @ts-ignore
    const project = req.project;
    const aiProjectId = project.aiProjectId.toString();
    const metadataId = project._id.toString();

    // 1. Set status immediately so polling picks it up
    tlog(`[DEBUG] Setting status to BOOTING for ${aiProjectId}`);
    mobileServerManager.setPodStatus(aiProjectId, 'BOOTING');

    // 2. Start the server (Async - don't await the full health check here)
    mobileServerManager.startServer(aiProjectId, metadataId).then(async () => {
        // Fetch project AGAIN to get the potentially updated activeMobilePodId
        const ProjectMetadataModule = await import('../models/ProjectMetadata.mongoose.js');
        const ProjectMetadata = ProjectMetadataModule.default;
        const updatedProject = await ProjectMetadata.findById(metadataId).select('+activeVitePodId +activeMobilePodId');
        
        const { publicUrl, internalUrl } = getUrls(aiProjectId, updatedProject?.activeMobilePodId);
        
        // Fix: Pass the activeVitePodId so we get the correct pw-vite URL instead of the 404 proj- URL
        const webUrl = viteServerManager.getProjectUrl(aiProjectId, updatedProject?.activeVitePodId);
        const finalWebUrl = webUrl || `https://proj-${aiProjectId.toLowerCase()}.${DEV_DOMAIN}`;

        tlog(`⏳ Connecting to: ${internalUrl}`);
        
        // Background Health Check & Trigger
        let isReachable = false;
        // Loop aggressively for a few seconds since we expect pre-warm to be almost instantly ready.
        for (let i = 0; i < 20; i++) { 
            try {
                const controller = new AbortController();
                setTimeout(() => controller.abort(), 2000); // 2s timeout
                if (!IS_CLOUD) { isReachable = true; break; }
                const r = await fetch(`${internalUrl}/_agent/health`, { signal: controller.signal });
                if (r.ok) { isReachable = true; break; }
            } catch (e: any) { 
                tlog(`[WaitLoop] Attempt ${i + 1} failed: ${e.name || e.message}`);
            }
            await new Promise(r => setTimeout(r, 1000)); // 1s wait between checks
        }

        if (isReachable) {
            tlog(`🚀 Sending START signal...`);
            await mobileServerManager.triggerAgentStart(aiProjectId, finalWebUrl, publicUrl);
            tlog(`✅ START signal sent successfully!`);
            // Set the state directly to 'BOOTING' / 'STARTING_METRO' since agent triggered
            mobileServerManager.setPodStatus(aiProjectId, 'BOOTING');
        } else {
             tlog(`❌ Background Start Failed: Timeout reaching ${internalUrl}`);
             // If we hit this, the newly claimed pod is fundamentally broken.
             mobileServerManager.setPodStatus(aiProjectId, 'STOPPED');
        }
    }).catch(e => {
        tlog(`💥 Background Start Error: ${e.message}`);
        mobileServerManager.setPodStatus(aiProjectId, 'STOPPED');
    });

    // 3. Return immediately to frontend. Do not wait for the background start to finish.
    res.json({ success: true, status: 'booting' });

  } catch (error: any) {
    tlog(`💥 Start failed: ${error.message}`);
    res.status(500).json({ error: error.message });
  }
};

export const getMobileStatus = async (req: Request, res: Response) => {
    if (rejectWhenRunnerV2Enabled(res)) return;
    // @ts-ignore
    const project = req.project;
    const projectId = project.aiProjectId.toString();
    const metadataId = project._id.toString();

    try {
        // MUST fetch latest to get correct activeMobilePodId, otherwise we poll the old dead pod!
        const ProjectMetadataModule = await import('../models/ProjectMetadata.mongoose.js');
        const ProjectMetadata = ProjectMetadataModule.default;
        const freshProject = await ProjectMetadata.findById(metadataId).select('activeMobilePodId');
        
        const { publicUrl, internalUrl } = getUrls(projectId, freshProject?.activeMobilePodId);

        const knownStatus = mobileServerManager.getPodStatus(projectId);
        console.log(`[MobileDebug] 🔎 Checking ${projectId} (Metadata: ${metadataId}). Known: ${knownStatus} | Target: ${internalUrl}`);

        try {
            console.log(`[MobileDebug] ⏳ Fetching health from: ${internalUrl}/_agent/health`);
            const controller = new AbortController();
            // Increased to 3000ms. If the pod restarted, it needs a moment to accept connections.
            setTimeout(() => controller.abort(), 3000); 
            
            const response = await fetch(`${internalUrl}/_agent/health`, { signal: controller.signal });
            console.log(`[MobileDebug] 📥 Fetch completed. Status: ${response.status} ${response.statusText}`);
            
            if (response.ok) {
                const data = await response.json();
                const agentStatus = data.internalStatus; 
                
                console.log(`[MobileDebug] ✅ Pod Replied with data:`, data);

                // ✅ 1. INSTALLING: Update manager and return
                if (['CLONING', 'INSTALLING', 'STARTING_SETUP'].includes(agentStatus)) {
                    mobileServerManager.setPodStatus(projectId, 'INSTALLING');
                    return res.json({ status: 'installing' });
                }

                // ✅ 2. RUNNING: Update manager and return
                if (['READY'].includes(agentStatus)) {
                    mobileServerManager.setPodStatus(projectId, 'READY');
                    return res.json({ status: 'running', url: publicUrl });
                }

                if (['STARTING_METRO'].includes(agentStatus)) {
                     mobileServerManager.setPodStatus(projectId, 'BOOTING');
                     return res.json({ status: 'booting' });
                }

                if (agentStatus === 'IDLE') return res.json({ status: 'stopped' }); 
                if (agentStatus === 'ERROR') return res.json({ status: 'stopped', error: 'Agent Error' });
                
                return res.json({ status: 'booting' });
            }
        } catch(e: any) { 
            console.log(`[MobileDebug] ❌ Pod Unreachable (${e.name || e.code}): ${e.message}`);
        }
        
        // ✅ SMART FALLBACK
        // Re-evaluate the known status because it might have changed during the 3-second fetch
        // (e.g. the user clicked "Start" while we were waiting for a dead pod to time out).
        const currentKnownStatus = mobileServerManager.getPodStatus(projectId);

        if (['BOOTING', 'INSTALLING', 'READY'].includes(currentKnownStatus)) {
            console.log(`[MobileDebug] 🛡️ Fallback Active. Known: ${currentKnownStatus} -> Returning 'booting'`);
            return res.json({ status: 'booting' });
        }

        // Add a safety check: if the pod is entirely unreachable and Knative is actively spinning up a fresh
        // prewarm pod that we just claimed, the local manager might have temporarily set it to STOPPED if the ping failed.
        // By returning 'booting' instead of 'stopped' here, we force the frontend to keep polling for another 3s.
        // Actually, if currentKnownStatus is STOPPED, we should just return stopped, 
        // BUT if it was literally just created, maybe booting. For now, returning stopped is correct if it's truly stopped.
        console.log(`[MobileDebug] 🛑 Fallback Stop. Known: ${currentKnownStatus} (Not in whitelist) -> Returning 'stopped'`);
        res.json({ status: 'stopped' });

    } catch (e: any) {
        console.error(`[MobileDebug] 🔥 Fatal Error: ${e.message}`);
        res.json({ status: 'stopped' });
    }
}
