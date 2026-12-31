import express from 'express';
import multer from 'multer';
import { requireAuth, attachUser, requireActiveAccount } from '../middleware/auth.js';
import {
  syncProfile,
  getProfile,
  updateProfile,
  updatePhoneNumber,
  deleteProfile,
  checkUsername,
  deleteAccount,
  getPublicProfile,
  updateShowcase,
  updateSocials,
  getAllProjects,
  getPublishedProjects,
  getShowcaseProjects
} from '../controllers/profileController.js';
import {
  uploadProfileAvatar,
  serveProfileAvatar,
  uploadProfileBanner,
  serveProfileBanner,
  deleteProfileAvatar,
  deleteProfileBanner
} from '../controllers/profileAvatarController.js';
import { optionalAuth } from '../middleware/optionalAuth.js';
import { recordPresence } from '../models/OperationalUsage.mongoose.js';

import { referralLink } from '../billing/referrals.js';

const router = express.Router();

const memoryStorage = multer.memoryStorage();
const imageFilter: multer.Options['fileFilter'] = (_req, file, cb) => {
  const allowed = ['image/jpeg', 'image/png', 'image/webp'];
  if (allowed.includes(file.mimetype)) cb(null, true);
  else cb(new Error('Only PNG, JPG, and WebP images are allowed'));
};
const avatarUpload = multer({
  storage: memoryStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: imageFilter,
});
const bannerUpload = multer({
  storage: memoryStorage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: imageFilter,
});

// --- Public Routes (No Auth Required) ---
router.get('/@:username', optionalAuth, getPublicProfile);
router.get('/@:username/showcase', optionalAuth, getShowcaseProjects);
router.get('/:profileId/avatar', serveProfileAvatar);
router.get('/:profileId/banner', serveProfileBanner);

// --- Secure Routes (Auth Required) ---
router.use(requireAuth, attachUser, requireActiveAccount);
router.post('/presence', async (req, res) => {
  await recordPresence(req.userId!);
  res.sendStatus(204);
});

router.post('/sync', syncProfile);
router.post('/referral-link', referralLink);
router.get('/', getProfile);
router.put('/:profileid', updateProfile);
router.patch('/:profileid/phone', updatePhoneNumber);
router.get('/check-username', checkUsername);
router.post('/:profileid/delete-account', deleteAccount);
router.delete('/:profileid', deleteProfile);
router.post('/:profileId/avatar', avatarUpload.single('avatar'), uploadProfileAvatar);
router.delete('/:profileId/avatar', deleteProfileAvatar);
router.post('/:profileId/banner', bannerUpload.single('banner'), uploadProfileBanner);
router.delete('/:profileId/banner', deleteProfileBanner);
router.put('/:profileid/showcase', updateShowcase);
router.put('/:profileid/socials', updateSocials);
router.get('/:profileid/projects', getAllProjects);
router.get('/:profileid/published-projects', getPublishedProjects);

export default router;
