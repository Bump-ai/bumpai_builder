import { resendRoutes } from './resendRoutes.js';
import express from 'express';
import multer from 'multer';
import { requireAuth, attachUser, requireActiveAccount } from '../middleware/auth.js';
import { optionalAuth } from '../middleware/optionalAuth.js';
import * as workspaceController from '../controllers/workspaceController.js';
import * as workspaceMembersController from '../controllers/workspaceMembersController.js';
import * as folderController from '../controllers/folderController.js';
import { getPublicWorkspace, getWorkspaceShowcase } from '../controllers/workspace/workspacePublicController.js';
import { updateWorkspaceProfile, updateWorkspaceSocials, updateWorkspaceShowcase, getWorkspaceProjects } from '../controllers/workspace/workspaceProfileController.js';
import {
  uploadWorkspaceAvatar, serveWorkspaceAvatar,
  uploadWorkspaceBanner, serveWorkspaceBanner,
  deleteWorkspaceAvatar, deleteWorkspaceBanner
} from '../controllers/workspaceAvatarController.js';
import { updateWorkspacePrivacy } from '../controllers/workspace/privacyController.js';
import { workspaceConnectors, connectorAdministration } from '../controllers/workspace/connectorsController.js';
import { shopifyWorkspaceRoutes } from './shopifyRoutes.js';
import { workspaceStripeRoutes } from './projectStripeRoutes.js';
import { workspaceSearchConsole } from './projectSeoRoutes.js';
import { workspaceSupabase } from './projectSupabaseRoutes.js';
import { readAgentPermissions, writeAgentPermissions } from '../services/agentPermissions.js';
import { AppDatabaseError } from '../services/app-database/config.js';
import { getAppOrigin } from '../utils/appOrigin.js';

const router = express.Router();

const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) cb(null, true);
    else cb(new Error('Only PNG, JPG, and WebP images are allowed'));
  }
});

router.post('/join', requireAuth, attachUser, requireActiveAccount, workspaceMembersController.joinWorkspace);

router.get('/join', (req, res) => {
    const token = req.query.token;
    const appUrl = getAppOrigin();
    res.redirect(302, `${appUrl}/join${token ? '?token=' + token : ''}`);
});

// --- Public Routes (No Auth Required) ---
router.get('/@:handle', optionalAuth, getPublicWorkspace);
router.get('/@:handle/showcase', optionalAuth, getWorkspaceShowcase);
router.get('/:workspaceId/avatar', serveWorkspaceAvatar);
router.get('/:workspaceId/banner', serveWorkspaceBanner);

// --- Secure Routes (Auth Required) ---
router.use(requireAuth, attachUser, requireActiveAccount);
router.use((req, res, next) => {
  if (req.method === 'GET') {
    res.setHeader('Cache-Control', 'private, no-store');
  }
  next();
});

router.use('/:workspaceId/resend', resendRoutes(false));

// Workspace profile management
router.get('/:workspaceId/projects', getWorkspaceProjects);
router.put('/:workspaceId/profile', updateWorkspaceProfile);
router.put('/:workspaceId/socials', updateWorkspaceSocials);
router.put('/:workspaceId/showcase', updateWorkspaceShowcase);

router.get('/', workspaceController.getUserWorkspaces);
router.get('/check-handle', workspaceController.checkHandle);
router.get('/folders', folderController.getUserFolders);
router.get('/invitations', workspaceMembersController.getReceivedInvitations);
router.post('/invitations/:inviteId/accept', workspaceMembersController.acceptReceivedInvitation);
router.delete('/invitations/:inviteId', workspaceMembersController.declineReceivedInvitation);
router.get('/:workspaceId', workspaceController.getWorkspace);
router.post('/', workspaceController.createWorkspace);
router.put('/:workspaceId', workspaceController.updateWorkspace);
router.post('/:workspaceId/avatar', avatarUpload.single('avatar'), uploadWorkspaceAvatar);
router.delete('/:workspaceId/avatar', deleteWorkspaceAvatar);
router.post('/:workspaceId/banner', avatarUpload.single('banner'), uploadWorkspaceBanner);
router.delete('/:workspaceId/banner', deleteWorkspaceBanner);
router.post('/:workspaceId/leave', workspaceMembersController.leaveWorkspace);
router.get('/:workspaceId/members', workspaceMembersController.getWorkspaceMembers);
router.put('/:workspaceId/members/:memberId/role', workspaceMembersController.updateMemberRole);
router.put('/:workspaceId/members/:memberId/credit-limit', workspaceMembersController.updateMemberCreditLimit);
router.delete('/:workspaceId/members/:memberId', workspaceMembersController.removeMember);
router.get('/:workspaceId/invites', workspaceMembersController.getPendingInvites);
router.post('/:workspaceId/invites', workspaceMembersController.inviteMember);
router.post('/:workspaceId/invite-links', workspaceMembersController.createInviteLink);
router.delete('/:workspaceId/invites/:inviteId', workspaceMembersController.revokeInvite);

router.patch('/:workspaceId/settings/privacy', updateWorkspacePrivacy);
router.route('/:workspaceId/connectors/administration').get(connectorAdministration).patch(connectorAdministration);
router.get('/:workspaceId/connectors', workspaceConnectors);
router.patch('/:workspaceId/connectors', workspaceConnectors);
router.use('/:workspaceId/search-console', workspaceSearchConsole);
router.use('/:workspaceId/stripe', workspaceStripeRoutes);
router.use('/:workspaceId/shopify', shopifyWorkspaceRoutes);
router.use('/:workspaceId/supabase', workspaceSupabase);
router.route('/:workspaceId/agent-permissions').get(agentPermissionSettings).patch(agentPermissionSettings);

async function agentPermissionSettings(req: express.Request, res: express.Response) {
  res.set('Cache-Control', 'private, no-store');
  const workspaceId = String(req.params.workspaceId);
  try {
    return res.json(req.method === 'PATCH' ? await writeAgentPermissions(workspaceId, req.userId!, req.body) : await readAgentPermissions(workspaceId, req.userId!));
  } catch (error) {
    if (error instanceof AppDatabaseError) return res.status(error.statusCode).json({ error: error.message, code: error.code });
    return res.status(503).json({ error: 'Builder permissions are temporarily unavailable.' });
  }
}

router.get('/:workspaceId/collaborators', workspaceMembersController.getWorkspaceCollaborators);
router.get('/:workspaceId/project-invites', workspaceMembersController.getWorkspaceProjectInvites);
router.get('/:workspaceId/creators', workspaceMembersController.getWorkspaceCreators);

router.get('/:workspaceId/folders', folderController.getWorkspaceFolders);
router.post('/:workspaceId/folders', folderController.createFolder);
router.put('/:workspaceId/folders/:folderId', folderController.renameFolder);
router.patch('/:workspaceId/folders/:folderId/visibility', folderController.updateFolderVisibility);
router.delete('/:workspaceId/folders/:folderId', folderController.deleteFolder);

export default router;
