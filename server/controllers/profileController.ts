// File: server/controllers/profileController.ts
// Barrel file — re-exports all profile controllers for backwards compatibility with routes.

export {
  syncProfile,
  getProfile,
  uploadAvatar,
  testProfile,
} from './profile/profileSyncController.js';

export {
  updateProfile,
  deleteProfile,
  updatePhoneNumber,
  deleteAccount,
} from './profile/profileUpdateController.js';

export {
  getPublicProfile,
  checkUsername,
} from './profile/profilePublicController.js';

export {
  updateShowcase,
  uploadBanner,
  updateSocials,
} from './profile/profileShowcaseController.js';

export {
  getAllProjects,
  getPublishedProjects,
  getShowcaseProjects,
} from './profile/profileProjectController.js';

export {
  generateRandomUsername,
  ensureUniqueUsername,
  deleteOldAvatarFile,
  ensureDefaultWorkspace,
} from './profile/profileHelpers.js';

export type {
  Auth0UserData,
  SyncProfileRequest,
  UpdateProfileRequest,
} from './profile/profileHelpers.js';
