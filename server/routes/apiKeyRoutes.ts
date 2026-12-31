import express from 'express';
import { requireAuth, attachUser, requireActiveAccount } from '../middleware/auth.js';
import { ApiKey } from '../models/ApiKey.mongoose.js';

const router = express.Router();

router.use(requireAuth, attachUser, requireActiveAccount);
router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  if (process.env.CREDENTIAL_BROKER_ENABLED === 'true') {
    return res.status(410).json({
      error: 'Legacy API-key routes are disabled; use the credential broker.',
      code: 'LEGACY_CREDENTIAL_ROUTE_DISABLED',
    });
  }
  next();
});

router.get('/keys', async (req, res) => {
  try {
    const userId = req.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const keys = await ApiKey.find({ userId })
      .select('-encryptedKey -serverSalt')
      .sort({ createdAt: -1 });

    const serialized = keys.map(k => ({
      id: k._id.toString(),
      provider: k.provider,
      label: k.label,
      isDefault: k.isDefault,
      createdAt: k.createdAt,
    }));

    console.log(`[API Key Route] 📋 GET /keys: ${serialized.length} keys for user ${userId}`);
    res.json({ success: true, keys: serialized });
  } catch (e: any) {
    console.error('[API Key Route] List failed:', e);
    res.status(500).json({ error: 'Failed to list keys' });
  }
});

router.get('/keys/:id/full', async (req, res) => {
  try {
    const userId = req.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const keyId = req.params.id;
    if (!keyId || keyId === 'undefined') {
      return res.status(400).json({ error: 'Invalid key ID' });
    }

    const key = await ApiKey.findOne({ _id: keyId, userId });
    if (!key) return res.status(404).json({ error: 'Key not found' });

    console.log(`[API Key Route] 🔑 GET /keys/${req.params.id}/full: ${key.provider} - ${key.label}`);
    res.json({
      success: true,
      key: {
        id: key._id.toString(),
        provider: key.provider,
        label: key.label,
        encryptedKey: key.encryptedKey,
        serverSalt: key.serverSalt,
      },
    });
  } catch (e: any) {
    console.error('[API Key Route] Full key failed:', e);
    res.status(500).json({ error: 'Failed to get key' });
  }
});

router.post('/keys', async (req, res) => {
  try {
    const { encryptedKey, provider, label, serverSalt } = req.body;
    console.log(`[API Key Route] 📥 POST /keys: provider=${provider}, label="${label}", encryptedKeyLen=${encryptedKey?.length}, saltLen=${serverSalt?.length}`);

    if (!encryptedKey || !provider || !serverSalt) {
      console.error('[API Key Route] ❌ Missing fields:', { hasEncrypted: !!encryptedKey, hasProvider: !!provider, hasSalt: !!serverSalt });
      return res.status(400).json({ error: 'Missing required fields' });
    }

    if (provider !== 'gemini' && provider !== 'openai' && provider !== 'opencode' && provider !== 'ollama' && provider !== 'deepseek') {
      return res.status(400).json({ error: 'Invalid provider' });
    }

    const userId = req.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const hasExisting = await ApiKey.exists({ userId });
    const isFirst = !hasExisting;
    console.log(`[API Key Route] 📝 First key for user: ${isFirst}`);

    const newKey = await ApiKey.create({
      userId,
      encryptedKey,
      provider,
      label: label || `${provider.charAt(0).toUpperCase() + provider.slice(1)} Key`,
      isDefault: isFirst,
      serverSalt,
    });

    console.log(`[API Key Route] ✅ Key saved: id=${newKey._id}, isDefault=${newKey.isDefault}`);

    res.json({
      success: true,
      key: {
        id: newKey._id.toString(),
        provider: newKey.provider,
        label: newKey.label,
        isDefault: newKey.isDefault,
        createdAt: newKey.createdAt,
      },
    });
  } catch (e: any) {
    console.error('[API Key Route] Create failed:', e);
    res.status(500).json({ error: 'Failed to save key' });
  }
});

router.delete('/keys/:id', async (req, res) => {
  try {
    const userId = req.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const keyId = req.params.id;
    if (!keyId || keyId === 'undefined') {
      console.log('[API Key Route] ❌ Invalid key ID:', keyId);
      return res.status(400).json({ error: 'Invalid key ID' });
    }

    console.log(`[API Key Route] 🗑️ DELETE /keys/${keyId} for user ${userId}`);

    const key = await ApiKey.findOne({ _id: keyId, userId });
    if (!key) {
      console.log('[API Key Route] ❌ Key not found');
      return res.status(404).json({ error: 'Key not found' });
    }

    console.log(`[API Key Route] 🗑️ Deleting key: ${key._id}, provider=${key.provider}, isDefault=${key.isDefault}`);
    await key.deleteOne();
    console.log('[API Key Route] ✅ Key deleted from DB');

    if (key.isDefault) {
      const nextKey = await ApiKey.findOne({ userId }).sort({ createdAt: -1 });
      if (nextKey) {
        console.log(`[API Key Route] ⭐ Setting new default: ${nextKey._id}`);
        nextKey.isDefault = true;
        await nextKey.save();
      } else {
        console.log('[API Key Route] ⚠️ No keys remaining for user');
      }
    }

    res.json({ success: true });
  } catch (e: any) {
    console.error('[API Key Route] Delete failed:', e);
    res.status(500).json({ error: 'Failed to delete key' });
  }
});

router.patch('/keys/:id/default', async (req, res) => {
  try {
    const userId = req.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const keyId = req.params.id;
    if (!keyId || keyId === 'undefined') {
      return res.status(400).json({ error: 'Invalid key ID' });
    }

    await ApiKey.updateMany({ userId }, { isDefault: false });

    const key = await ApiKey.findOne({ _id: keyId, userId });
    if (!key) return res.status(404).json({ error: 'Key not found' });

    key.isDefault = true;
    await key.save();

    res.json({ success: true, key: { id: key._id.toString(), provider: key.provider, label: key.label, isDefault: true } });
  } catch (e: any) {
    console.error('[API Key Route] Set default failed:', e);
    res.status(500).json({ error: 'Failed to set default' });
  }
});

router.get('/active', async (req, res) => {
  try {
    const userId = req.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const activeKey = await ApiKey.findOne({ userId, isDefault: true });

    if (!activeKey) {
      console.log(`[API Key Route] 🎯 GET /active: No active key for user ${userId}`);
      return res.json({ success: true, activeKey: null });
    }

    console.log(`[API Key Route] 🎯 GET /active: ${activeKey.provider} - ${activeKey.label} (id: ${activeKey._id})`);
    res.json({
      success: true,
      activeKey: {
        id: activeKey._id.toString(),
        provider: activeKey.provider,
        label: activeKey.label,
        encryptedKey: activeKey.encryptedKey,
        serverSalt: activeKey.serverSalt,
        createdAt: activeKey.createdAt,
      },
    });
  } catch (e: any) {
    console.error('[API Key Route] Active key failed:', e);
    res.status(500).json({ error: 'Failed to get active key' });
  }
});

export default router;
