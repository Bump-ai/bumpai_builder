import { createStorage } from '../local/storage.js';
import express from 'express';
import multer from 'multer';
import FormData from 'form-data';
import fetch from 'node-fetch';
import mongoose from 'mongoose';
import * as crypto from 'crypto';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { checkProjectAccess } from '../utils/workspaceUtils.js';
import { RemoteExecutionService } from '../services/RemoteExecutionService.js';
import { getProjectsBucketName } from '../utils/runtimeStorageConfig.js';
import { hasValidAttachmentSignature } from '../security/attachmentValidation.js';

const router = express.Router();
const storageClient = createStorage();

// Use memory storage to avoid touching the disk on the Main App pod
const storage = multer.memoryStorage();

// Allowed file types for chat attachments
const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf', 'text/plain', 'text/csv'];
const ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.pdf', '.txt', '.csv'];

const fileFilter = (req: any, file: any, cb: any) => {
  // Extract extension manually since path.extname won't work perfectly on memory buffers without the path module,
  // but we can just use the originalname.
  const nameParts = file.originalname.split('.');
  const ext = nameParts.length > 1 ? '.' + nameParts.pop()?.toLowerCase() : '';
  
  if (ALLOWED_MIME_TYPES.includes(file.mimetype) && ALLOWED_EXTENSIONS.includes(ext)) {
    cb(null, true);
  } else {
    cb(new Error('Invalid file type. Only images, PDFs, text files, and CSVs are allowed.'), false);
  }
};

const upload = multer({ 
  storage: storage,
  fileFilter: fileFilter,
  limits: { fileSize: 10 * 1024 * 1024 } // 10MB limit per file
});

// Route: POST /api/uploads/chat-attachments
router.post('/chat-attachments', (req, res) => {
  console.log(`[UploadRoutes] 📥 Received upload request. Headers:`, req.headers['content-length'] ? `${req.headers['content-length']} bytes` : 'unknown size');
  const uploadArray = upload.array('files', 10);
  
  uploadArray(req, res, async (err) => {
    if (err instanceof multer.MulterError) {
      return res.status(400).json({ success: false, error: `Upload error: ${err.message}` });
    } else if (err) {
      return res.status(400).json({ success: false, error: err.message });
    }
    
    // @ts-ignore
    const files = req.files as Express.Multer.File[];
    const { projectId } = req.body;
    
    if (!files || files.length === 0) {
      return res.status(400).json({ success: false, error: 'No files uploaded or files were rejected.' });
    }

    if (files.some(file => !hasValidAttachmentSignature(file))) {
      return res.status(400).json({ success: false, error: 'One or more files do not match their declared file type.' });
    }

    if (!projectId) {
      return res.status(400).json({ success: false, error: 'projectId is required in the form data.' });
    }

    try {
      // Find the project using either its metadata _id OR its aiProjectId reference
      const orConditions = [];
      if (mongoose.Types.ObjectId.isValid(projectId)) {
        orConditions.push({ _id: projectId });
        orConditions.push({ aiProjectId: projectId });
      }

      if (orConditions.length === 0) {
        return res.status(400).json({ success: false, error: 'Invalid project ID format.' });
      }

      const project = await ProjectMetadata.findOne({ $or: orConditions }).select('+agentSecret activeVitePodId aiProjectId userId workspaceId sharedWith visibility');
      
      if (!project || (process.env.RUNNER_POOL_V2 !== 'true' && !project.agentSecret)) {
        return res.status(404).json({ success: false, error: 'Project not found.' });
      }

      const authenticatedUserId = req.userId;
      if (!authenticatedUserId) {
        return res.status(401).json({ success: false, error: 'Authentication required.' });
      }
      const access = await checkProjectAccess(project, authenticatedUserId);
      if (!access.hasAccess) {
        return res.status(404).json({ success: false, error: 'Project not found.' });
      }
      if (access.role === 'viewer') {
        return res.status(403).json({ success: false, error: 'Editor access is required to upload files.' });
      }

      // Use the canonical aiProjectId for all subsequent logic
      const actualAiProjectId = project.aiProjectId.toString();

      const identity = await RemoteExecutionService.getControlIdentity(actualAiProjectId);
      
      // Setup GCS Bucket
      const bucketName = getProjectsBucketName();
      const bucket = storageClient.bucket(bucketName);
      const safeUserId = project.userId.replace(/\|/g, '_');
      
      // Process Files
      const formData = new FormData();
      const processedFiles: any[] = [];
      const gcsUploadPromises: Promise<any>[] = [];

      for (const f of files) {
          // Generate a clean, globally unique name for the file
          // e.g., "b3f9a2-image.png" instead of massive timestamps and UUIDs
          const shortId = crypto.randomBytes(16).toString('hex');
          const safeOriginalName = f.originalname.replace(/[^a-zA-Z0-9.\-_]/g, '_').slice(-120) || 'attachment';
          const finalFilename = `${shortId}-${safeOriginalName}`;

          // Append to proxy form-data with the new unique name
          formData.append('files', f.buffer, {
             filename: finalFilename,
             contentType: f.mimetype
          });

          // Define GCS Path
          const gcsPath = `projects/user-${safeUserId}/project-${actualAiProjectId}/chat-images/${finalFilename}`;
          const gcsFile = bucket.file(gcsPath);

          // Queue GCS Upload
          const uploadPromise = gcsFile.save(f.buffer, {
              contentType: f.mimetype,
              resumable: false // Fast memory-to-memory upload
          });
          gcsUploadPromises.push(uploadPromise);

          // Prepare final file object for the frontend
          // The proxy URL will be handled by a secure file route
          const proxyUrl = `/api/projects/${actualAiProjectId}/images/${finalFilename}`;
          console.log(`[UploadRoutes] Generated Secure Proxy URL: ${proxyUrl}`);
          
          processedFiles.push({
              name: f.originalname, // Original name for display
              filename: finalFilename, // Unique internal name
              mimeType: f.mimetype,
              url: proxyUrl // The secure proxy URL
          });
      }

      try {
          // Run GCS uploads and Agent proxy concurrently
          const [agentRes] = await Promise.all([
             fetch(`${identity.baseUrl}/_agent/fs/upload`, {
                method: 'POST',
                headers: {
                  ...identity.headers,
                  ...formData.getHeaders()
                },
                body: formData,
                signal: AbortSignal.timeout(60_000)
             }),
             Promise.all(gcsUploadPromises)
          ]);
          
          if (!agentRes.ok) {
            const errorText = await agentRes.text();
            console.error('[UploadRoutes] Agent rejected upload:', agentRes.status, errorText.slice(0, 500));
            return res.status(502).json({ success: false, error: 'The project runtime rejected the upload.' });
          }

          const agentData = await agentRes.json() as { success?: boolean; files?: Array<{ originalName: string; path: string }> };
          if (!agentData.success || !Array.isArray(agentData.files) || agentData.files.length !== processedFiles.length) {
            return res.status(502).json({ success: false, error: 'The project runtime did not confirm every uploaded file. Please retry.' });
          }
          
          // Merge agent paths with our structured file data
          const finalResponseData = [];
          for (const file of processedFiles) {
            const saved = agentData.files.find(entry => entry.originalName === file.filename);
            if (!saved || !/^\/app\/\.bumpai\/attachments\/[\w.-]+$/.test(saved.path) || saved.path.endsWith('/..') || saved.path.endsWith('/.')) {
              return res.status(502).json({ success: false, error: 'The project runtime did not confirm the uploaded file path. Please retry.' });
            }
            finalResponseData.push({ ...file, path: saved.path });
          }

          return res.json({ success: true, files: finalResponseData });
      } catch (fetchError: any) {
          console.error(`[UploadRoutes] ❌ Fetch Error Proxying to Agent or GCS:`, fetchError);
          return res.status(500).json({ success: false, error: 'Could not process file upload.' });
      }
    } catch (dbError: any) {
      console.error(`[UploadRoutes] ❌ DB Error:`, dbError);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  });
});

export default router;
