// File: server/routes/integrationRoutes.ts
import express from 'express';
import {
  getIntegrations,
  getIntegrationById,
  getFeaturedIntegrations,
} from '../controllers/integrationController.js';

const router = express.Router();

/**
 * @route   GET /api/integrations
 * @desc    Get integrations with pagination and filtering
 */
router.get('/', getIntegrations);

/**
 * @route   GET /api/integrations/featured
 * @desc    Get featured integrations
 */
router.get('/featured', getFeaturedIntegrations);

/**
 * @route   GET /api/integrations/:integrationid
 * @desc    Get integration by ID
 */
router.get('/:integrationid', getIntegrationById);

export default router;