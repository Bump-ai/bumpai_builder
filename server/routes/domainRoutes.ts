// File: server/routes/domainRoutes.ts
import express from 'express';
import { addDomain, getDomainStatus, removeDomain } from '../controllers/domainController.js';
import { requireAuth, attachUser, requireActiveAccount } from '../middleware/auth.js';
import { validateProjectOwnership } from '../middleware/projectOwnership.js';

const router = express.Router();

// All routes are protected by auth
router.use(requireAuth, attachUser, requireActiveAccount);

router.post('/:projectId', validateProjectOwnership, addDomain);
router.get('/:projectId/status', validateProjectOwnership, getDomainStatus);
router.delete('/:projectId', validateProjectOwnership, removeDomain);

export default router;
