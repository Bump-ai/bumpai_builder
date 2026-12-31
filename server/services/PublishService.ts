import { createStorage } from '../local/storage.js';
import { isLocalMode } from '../local/config.js';
import { localPublishedUrl } from '../local/contentUrls.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { Session } from '../models.js';
import { activeRequests } from '../ai-engine/index.js';
import { clearGlobalAiActiveState, setGlobalAiActiveState } from './SocketManager.js';
import { trackGeneration } from './generationLifecycle.js';
import { getStaticAssetCacheControl } from './staticAssetCache.js';
import { getProjectsBucketName } from '../utils/runtimeStorageConfig.js';
import { resolveInternalPreviewPrefix } from './projectStorage.js';
import { prepareSupabasePublication } from './supabase/ProjectSupabaseService.js';
import { SupabaseError } from './supabase/policy.js';
import { verifyPublishedAppBackend } from './app-database/source.js';
import { AppDatabaseError } from './app-database/config.js';
import { draftRunnerReady, refreshProjectDraft } from './ProjectDraftService.js';
import { preflightPublication, PublicationLimitError, updatePublication } from './publicationCapacity.js';

type PublishSource = { sourceEditOwner: AbortController; expectedSourceRevision?: string };

export class PublishBusyError extends Error {
    constructor() {
        super('Bump is working on this project. Try publishing again once the current work finishes.');
    }
}

export class PublishService {
    private static storage = createStorage();

    private static getPublishedBucketName(): string {
        const bucket = process.env.GCP_PUBLISHED_BUCKET_NAME || process.env.PUBLISHED_BUCKET_NAME;
        if (!bucket) throw new Error('Published bucket is not configured');
        return bucket;
    }

    /**
     * Determines the Content-Type based on extension
     */
    private static getContentType(filePath: string): string {
        const ext = (filePath.split('.').pop() || '').toLowerCase();
        switch (ext) {
            case 'html': return 'text/html';
            case 'css': return 'text/css';
            case 'js': return 'application/javascript';
            case 'json': return 'application/json';
            case 'xml': return 'application/xml';
            case 'txt': return 'text/plain';
            case 'png': return 'image/png';
            case 'jpg': case 'jpeg': return 'image/jpeg';
            case 'svg': return 'image/svg+xml';
            case 'ico': return 'image/x-icon';
            case 'woff': return 'font/woff';
            case 'woff2': return 'font/woff2';
            default: return 'application/octet-stream';
        }
    }

    public static async publishProject(projectId: string, userId: string, publishedSubdomain: string, options?: PublishSource): Promise<string> {
        // An authorized agent publish already owns the source. Manual publishing
        // takes that same lock through verification and copying the public build.
        if (options) return this.publishSavedDraft(projectId, userId, publishedSubdomain, options);
        const session = await Session.findOne({ project: projectId }).sort({ updatedAt: -1 }).select('_id').lean();
        if (!session) return this.publishSavedDraft(projectId, userId, publishedSubdomain);

        const sessionId = String(session._id);
        if (activeRequests.has(sessionId)) throw new PublishBusyError();
        const owner = new AbortController();
        activeRequests.set(sessionId, owner);
        let acquired = false;
        try {
            acquired = await setGlobalAiActiveState(sessionId, 'active');
            if (!acquired) throw new PublishBusyError();
            return await trackGeneration(this.publishSavedDraft(projectId, userId, publishedSubdomain, { sourceEditOwner: owner }));
        } finally {
            if (acquired) await clearGlobalAiActiveState(sessionId);
            if (activeRequests.get(sessionId) === owner) activeRequests.delete(sessionId);
        }
    }

    private static async publishSavedDraft(projectId: string, userId: string, publishedSubdomain: string, options?: PublishSource): Promise<string> {
        console.log(`[PublishService] 🚀 Starting publish process for project: ${projectId}`);
        
        try {
            if (!publishedSubdomain) {
                throw new Error('publishedSubdomain is required to publish');
            }
            const draft = await ProjectMetadata.findOne({ aiProjectId: projectId }).lean();
            if (draft) await preflightPublication(draft);
            if (draft && draftRunnerReady(draft)) {
                if (!await refreshProjectDraft(projectId, { force: true, ...options })) throw new Error('The latest draft could not be verified for publishing. Fix the preview errors or wait for the current edit to finish, then try again.');
            } else if (draft?.draftCheckpointRevision && draft.draftCheckpointRevision !== draft.internalPreviewRevision) {
                throw new Error('The saved draft is newer than its static preview. Open the live preview to verify it before publishing.');
            }

            const privateBucketName = getProjectsBucketName();
            const publishedBucketName = this.getPublishedBucketName();
            
            const privateBucket = this.storage.bucket(privateBucketName);
            const publishedBucket = this.storage.bucket(publishedBucketName);

            const sourcePrefix = await resolveInternalPreviewPrefix(projectId, privateBucket);
            
            const destPrefix = `project-${publishedSubdomain}/`;

            const projectMeta = await ProjectMetadata.findOne({ aiProjectId: projectId }).lean();
            if (!projectMeta || !projectMeta.hasSuccessfulBuild) {
                console.error(`[PublishService] ❌ Rejecting publish for ${projectId} because hasSuccessfulBuild is false in database.`);
                throw new Error("No successful build found to publish. Please wait for the AI to finish generating the project first.");
            }

            const publishedDomain = process.env.PUBLISHED_DOMAIN || process.env.PREVIEW_DOMAIN;
            if (!publishedDomain && !isLocalMode()) throw new Error('Published domain is not configured');
            const publishedEnvironment = (process.env.BUMPAI_ENVIRONMENT || '').toLowerCase();
            if (publishedEnvironment !== 'dev' && publishedEnvironment !== 'prod') {
                throw new Error('BUMPAI_ENVIRONMENT must be configured before publishing');
            }
            const publishedUrl = isLocalMode()
                ? localPublishedUrl(publishedSubdomain)
                : `https://${publishedSubdomain}.${publishedDomain}`;
            await prepareSupabasePublication(projectMeta, new URL(publishedUrl).origin, userId);
            await verifyPublishedAppBackend(projectMeta);

            console.log(`[PublishService] Looking for internal preview at gs://${privateBucketName}/${sourcePrefix}`);

            const [files] = await privateBucket.getFiles({ prefix: sourcePrefix });

            if (!files || files.length === 0) {
                console.error(`[PublishService] ❌ No internal preview files found for project ${projectId} in bucket.`);
                throw new Error("No successful build found to publish. Please wait for the AI to finish generating the project first.");
            }

            console.log(`[PublishService] Found ${files.length} files. Preparing to copy to gs://${publishedBucketName}/${destPrefix}...`);

            try {
                await publishedBucket.deleteFiles({ prefix: destPrefix });
                console.log(`[PublishService] Cleared old files from gs://${publishedBucketName}/${destPrefix}`);
            } catch (e: any) {
                console.log(`[PublishService] Note: No existing published files were cleared (${e.message})`);
            }

            let copiedCount = 0;
            const CONCURRENCY_LIMIT = 10;
            
            for (let i = 0; i < files.length; i += CONCURRENCY_LIMIT) {
                const chunk = files.slice(i, i + CONCURRENCY_LIMIT);
                await Promise.all(chunk.map(async (file) => {
                    try {
                        const relativePath = file.name.substring(sourcePrefix.length);
                        if (!relativePath) return;

                        const destObjectName = `${destPrefix}${relativePath}`;
                        const destinationFile = publishedBucket.file(destObjectName);
                        
                        await file.copy(destinationFile);
                        
                        await destinationFile.setMetadata({
                            cacheControl: getStaticAssetCacheControl(relativePath),
                            contentType: this.getContentType(relativePath)
                        });
                        
                        copiedCount++;
                    } catch (copyErr: any) {
                        console.error(`[PublishService] ❌ Failed to copy file ${file.name}:`, copyErr.message);
                        throw copyErr;
                    }
                }));
                console.log(`[PublishService] Progress: ${Math.min(i + CONCURRENCY_LIMIT, files.length)}/${files.length} files copied...`);
            }

            console.log(`[PublishService] ✅ Successfully published ${copiedCount} files for project: ${projectId}`);

            await updatePublication(projectMeta._id, {
                lastPublishedAt: new Date(), publishedUrl, publishedSubdomain, publishedEnvironment
            });

            return publishedUrl;

        } catch (error: any) {
            console.error(`[PublishService] ❌ Publishing failed for project ${projectId}:`, error);
            if (error instanceof SupabaseError || error instanceof AppDatabaseError || error instanceof PublicationLimitError) throw error;
            if (error.message && error.message.includes("No successful build")) {
                throw error;
            }
            throw new Error(`Publishing failed: ${error.message || 'Internal Server Error'}`);
        }
    }

    public static async unpublishProject(projectId: string, publishedSubdomain?: string): Promise<void> {
        console.log(`[PublishService] 🗑️ Starting unpublish process for project: ${projectId}`);
        
        try {
            const publishedBucketName = this.getPublishedBucketName();
            const publishedBucket = this.storage.bucket(publishedBucketName);
            const destPrefix = publishedSubdomain
                ? `project-${publishedSubdomain}/`
                : `project-${projectId}/`;

            try {
                await publishedBucket.deleteFiles({ prefix: destPrefix });
                console.log(`[PublishService] 🗑️ Deleted published files from gs://${publishedBucketName}/${destPrefix}`);
            } catch (e: any) {
                console.log(`[PublishService] Note: No published files were found to delete (${e.message})`);
            }

            await ProjectMetadata.updateOne(
                { aiProjectId: projectId },
                { $set: { publishedUrl: null, lastPublishedAt: null, publishedSubdomain: null, publishedEnvironment: null } }
            );

            console.log(`[PublishService] ✅ Successfully unpublished project: ${projectId}`);
        } catch (error: any) {
            console.error(`[PublishService] ❌ Unpublishing failed for project ${projectId}:`, error);
            throw new Error(`Unpublishing failed: ${error.message || 'Internal Server Error'}`);
        }
    }
}
