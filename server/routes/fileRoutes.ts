// File: server/routes/fileRoutes.ts
import express from 'express';
import { RemoteExecutionService } from '../services/RemoteExecutionService.js';
import { validateProjectOwnership } from '../middleware/projectOwnership.js';
import { fileOperationLimiter } from '../middleware/rateLimiting.js'; // <-- NEW
import { Request, Response } from 'express';

const router = express.Router();

/**
 * This route is used by the frontend builder to read file content.
 * It is secured by:
 * 1. requireAuth (in server.ts)
 * 2. attachUser (in server.ts)
 * 3. fileOperationLimiter (NEW: rate limiting)
 * 4. validateProjectOwnership (finds project, checks user owns it)
 */
router.get(
  '/content/:projectId',
  fileOperationLimiter, // <-- NEW: Apply rate limiting
  validateProjectOwnership,
  async (req: Request, res: Response) => {
    try {
      // @ts-ignore
      const project = req.project;
      const requestedPath = req.query.path as string;
      
      // Fetch content from the remote agent pod
      const content = await RemoteExecutionService.readFile(project.aiProjectId.toString(), requestedPath);
      
      res.json({
        success: true,
        content,
        path: requestedPath
      });
    } catch (error) {
      console.error('Error reading file from remote agent:', error);
      res.status(500).json({ error: 'Failed to read file from project environment' });
    }
  }
);

export default router;