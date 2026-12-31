import express from 'express';
import rateLimit from 'express-rate-limit';
import { requireAuth, attachUser, requireActiveAccount } from '../middleware/auth.js';
import { CredentialService } from '../services/credentials/CredentialService.js';
import { Credential } from '../models/Credential.mongoose.js';
import { ApiKey } from '../models/ApiKey.mongoose.js';

const router = express.Router();
const service = new CredentialService();

router.use(requireAuth, attachUser, requireActiveAccount);
router.use(rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.userId as string,
}));
router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});

function serialize(record: any, migrationRequired = false) {
  return {
    id: record._id.toString(),
    provider: record.provider,
    label: record.label,
    maskedKey: record.maskedKey || null,
    isDefault: Boolean(record.isDefault),
    schemaVersion: migrationRequired ? 1 : 2,
    migrationRequired,
    createdAt: record.createdAt,
  };
}

router.get('/keys', async (req, res, next) => {
  try {
    const userId = req.userId as string;
    const [credentials, legacy] = await Promise.all([
      service.list(userId),
      ApiKey.find({ userId }).select('-encryptedKey -serverSalt').sort({ createdAt: -1 }).lean(),
    ]);
    res.json({
      success: true,
      keys: [
        ...credentials.map((record) => serialize(record)),
        ...legacy.map((record) => serialize(record, true)),
      ],
    });
  } catch (error) {
    next(error);
  }
});

router.post('/keys', async (req, res, next) => {
  try {
    const record = await service.create({
      userId: req.userId as string,
      provider: req.body?.provider,
      label: req.body?.label,
      secret: req.body?.key,
    });
    res.status(201).json({ success: true, key: serialize(record) });
  } catch (error) {
    next(error);
  }
});

router.get('/keys/:id/migration-material', async (req, res, next) => {
  try {
    const userId = req.userId as string;
    // An open Builder tab can retain its old selection after the first migration.
    const current = await Credential.findOne({ userId, $or: [{ _id: req.params.id }, { migratedFromLegacyId: req.params.id }] }).select('_id').lean().catch(() => null);
    if (current) return res.json({ success: true, migrationRequired: false, credentialId: current._id.toString() });
    const legacy = await ApiKey.findOne({ _id: req.params.id, userId }).lean().catch(() => null);
    if (!legacy) return res.status(404).json({ error: 'Credential not found', code: 'CREDENTIAL_NOT_FOUND' });
    res.json({
      success: true,
      migrationRequired: true,
      legacy: {
        id: legacy._id.toString(),
        provider: legacy.provider,
        label: legacy.label,
        encryptedKey: legacy.encryptedKey,
        serverSalt: legacy.serverSalt,
      },
    });
  } catch (error) {
    next(error);
  }
});

router.post('/keys/:id/migrate', async (req, res, next) => {
  try {
    const userId = req.userId as string;
    const alreadyMigrated = await Credential.findOne({ migratedFromLegacyId: req.params.id, userId }).lean().catch(() => null);
    if (alreadyMigrated) return res.json({ success: true, key: serialize(alreadyMigrated) });
    const legacy = await ApiKey.findOne({ _id: req.params.id, userId });
    if (!legacy) return res.status(404).json({ error: 'Legacy credential not found', code: 'CREDENTIAL_NOT_FOUND' });
    let record;
    try {
      record = await service.create({
        userId,
        provider: legacy.provider,
        label: legacy.label,
        secret: req.body?.key,
        migratedFromLegacyId: legacy._id,
      });
    } catch (error: any) {
      if (error?.code !== 11000) throw error;
      record = await Credential.findOne({ migratedFromLegacyId: legacy._id, userId });
      if (!record) throw error;
    }
    await legacy.deleteOne();
    res.json({ success: true, key: serialize(record) });
  } catch (error) {
    next(error);
  }
});

router.delete('/keys/:id', async (req, res, next) => {
  try {
    const userId = req.userId as string;
    const removed = await service.remove(userId, req.params.id);
    if (!removed) {
      const legacy = await ApiKey.findOneAndDelete({ _id: req.params.id, userId }).catch(() => null);
      if (!legacy) return res.status(404).json({ error: 'Credential not found', code: 'CREDENTIAL_NOT_FOUND' });
    }
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

router.patch('/keys/:id/default', async (req, res, next) => {
  try {
    const record = await service.setDefault(req.userId as string, req.params.id);
    if (!record) return res.status(404).json({ error: 'Credential not found', code: 'CREDENTIAL_NOT_FOUND' });
    res.json({ success: true, key: serialize(record) });
  } catch (error) {
    next(error);
  }
});

export default router;
