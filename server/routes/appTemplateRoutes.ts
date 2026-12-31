// File: server/routes/appTemplateRoutes.ts
import express from 'express';
import { getAllAppTemplates } from '../controllers/appTemplateController.js';

const router = express.Router();

// GET /api/app-templates - Get all app templates
router.get('/', getAllAppTemplates);

export default router;