import express from 'express';
import { attachUser, requireActiveAccount, requireAuth } from '../middleware/auth.js';
import { cancelScheduledChange, checkout, getBillingHistory, getPlans, getSummary, getUsageReport, previewChange } from '../billing/billingController.js';

const router = express.Router();
router.use(requireAuth, attachUser, requireActiveAccount);
router.get('/plans', getPlans);
router.get('/summary', getSummary);
router.get('/usage', getUsageReport);
router.get('/history', getBillingHistory);
router.post('/preview', previewChange);
router.post('/checkout', checkout);
router.post('/scheduled-change/cancel', cancelScheduledChange);

export default router;
