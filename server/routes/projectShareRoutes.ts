import express from 'express';
import { requireAuth, attachUser, requireActiveAccount } from '../middleware/auth.js';
import { inviteByEmail, createInviteLink, generatePreviewToken } from '../controllers/projectShareInviteController.js';
import { joinProject, leaveProject } from '../controllers/projectShareJoinController.js';
import { getAccessList, revokeInvite, revokePreviewToken, updatePreviewToken, removeSharedUser, updateSharedUserRole, updateSharedUserCreditLimit } from '../controllers/projectShareManageController.js';

const router = express.Router();

router.post('/share/join', requireAuth, attachUser, requireActiveAccount, joinProject);

router.use(requireAuth, attachUser, requireActiveAccount);

router.post('/:projectId/share/invite', inviteByEmail);
router.post('/:projectId/share/invite-link', createInviteLink);
router.post('/:projectId/share/preview-token', generatePreviewToken);
router.get('/:projectId/share/access', getAccessList);
router.delete('/:projectId/share/invites/:inviteId', revokeInvite);
router.delete('/:projectId/share/preview-tokens/:tokenId', revokePreviewToken);
router.patch('/:projectId/share/preview-tokens/:tokenId', updatePreviewToken);
router.delete('/:projectId/share/users/:userId', removeSharedUser);
router.put('/:projectId/share/users/:userId/role', updateSharedUserRole);
router.put('/:projectId/share/users/:userId/credit-limit', updateSharedUserCreditLimit);
router.post('/:projectId/share/leave', leaveProject);

export default router;
