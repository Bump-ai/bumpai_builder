// File: src/pages/api/published-auth.ts
// Auth endpoint for published sites with restricted visibility.
//
// Flow:
// 1. Worker redirects here when user visits a restricted published site
// 2. This endpoint checks Auth0 session and project access
// 3. If authorized, generates a short-lived, project-scoped handoff token
// 4. The published-site Worker exchanges it for a host-only session cookie
// 5. The Worker validates that cookie on subsequent requests

import { auth0 } from '@/lib/auth0';
import type { NextApiRequest, NextApiResponse } from 'next';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import {
  addPublishedAuthHandoff,
  PUBLISHED_AUTH_HANDOFF_TTL_SECONDS,
  validatePublishedReturnTo,
} from '../../../server/publishedAuth';

async function ensureDbConnection() {
  if (mongoose.connection.readyState === 1) return;
  const uri = process.env.MONGODB_URI || process.env.DATABASE_URL;
  if (!uri) throw new Error('MONGODB_URI not set');
  await mongoose.connect(uri);
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { projectId, returnTo } = req.query;
    if (!projectId || typeof projectId !== 'string') {
      console.log('[PublishedAuth] ❌ Missing projectId:', projectId);
      return res.status(400).json({ error: 'Missing projectId' });
    }

    const returnToUrl = typeof returnTo === 'string' ? returnTo : null;
    if (!returnToUrl) {
      console.log('[PublishedAuth] ❌ Missing returnTo URL');
      return res.status(400).json({ error: 'Missing returnTo URL' });
    }

    console.log(`[PublishedAuth] 🔍 Checking access for projectId: ${projectId}`);

    await ensureDbConnection();

    const db = mongoose.connection.db;
    if (!db) throw new Error('Database not connected');

    const projectsCollection = db.collection('projectmetadatas');
    const membersCollection = db.collection('workspacemembers');

    // CRITICAL: aiProjectId is stored as ObjectId in MongoDB, must convert string
    let aiProjectIdObj: any = projectId;
    try {
      aiProjectIdObj = new mongoose.Types.ObjectId(projectId);
      console.log(`[PublishedAuth] ✅ Converted to ObjectId: ${aiProjectIdObj}`);
    } catch {
      console.log(`[PublishedAuth] ⚠️ Not a valid ObjectId, using string match`);
    }

    const project = await projectsCollection.findOne({ aiProjectId: aiProjectIdObj });
    if (!project) {
      console.log(`[PublishedAuth] ❌ Project not found for aiProjectId: ${projectId}`);
      return res.status(404).json({ error: 'Project not found' });
    }

    const safeReturnTo = validatePublishedReturnTo(returnToUrl, project);
    if (!safeReturnTo) {
      return res.status(400).json({ error: 'Invalid return URL' });
    }

    const visibility = project.publishVisibility || 'public';
    console.log(`[PublishedAuth] 📋 Project visibility: ${visibility}`);

    // Public sites don't need auth
    if (visibility === 'public') {
      console.log(`[PublishedAuth] ✅ Public site, redirecting to: ${returnToUrl}`);
      return res.redirect(safeReturnTo.toString());
    }

    // Check Auth0 session
    const session = await auth0.getSession(req);
    if (!session || !session.user || !session.user.sub) {
      console.log(`[PublishedAuth] 🔒 No active session, redirecting to login`);
      // Not logged in - redirect to login, then come back here
      const loginReturnTo = encodeURIComponent(req.url || '');
      return res.redirect(`/auth/login?returnTo=${loginReturnTo}`);
    }

    const userSub = session.user.sub;
    console.log(`[PublishedAuth] 👤 User authenticated: ${userSub}`);

    // Check access based on visibility
    let allowed = false;

    if (visibility === 'workspace') {
      console.log(`[PublishedAuth] 🔍 Checking workspace membership for workspaceId: ${project.workspaceId}`);
      const membership = await membersCollection.findOne({
        workspaceId: project.workspaceId,
        userId: userSub
      });
      allowed = !!membership;
      console.log(`[PublishedAuth] ${allowed ? '✅' : '❌'} Workspace membership: ${allowed}`);
    } else if (visibility === 'selected') {
      const allowedMembers = project.publishAllowedMembers || [];
      allowed = allowedMembers.includes(userSub);
      console.log(`[PublishedAuth] 🔍 Checking selected members (${allowedMembers.length} allowed). User allowed: ${allowed}`);
    }

    if (!allowed && project.sharedWith && Array.isArray(project.sharedWith)) {
      const sharedEntry = project.sharedWith.find((s: any) => s.userId === userSub);
      if (sharedEntry) {
        allowed = true;
        console.log(`[PublishedAuth] ✅ User allowed via project sharedWith`);
      }
    }

    if (!allowed) {
      console.log(`[PublishedAuth] 🚫 Access denied for user ${userSub}`);
      return res.status(403).json({
        error: 'Access denied',
        message: 'You do not have permission to view this site.',
        visibility
      });
    }

    console.log(`[PublishedAuth] ✅ Access granted. Generating JWT...`);

    // Generate signed JWT with a SEPARATE secret (not AUTH0_SECRET)
    // This secret is ONLY used for published site access tokens
    const jwtSecret = process.env.PUBLISHED_SITE_SECRET;
    if (!jwtSecret) {
      console.error('[PublishedAuth] ❌ PUBLISHED_SITE_SECRET not configured');
      throw new Error('PUBLISHED_SITE_SECRET not configured. Add it to your .env and Cloudflare Worker.');
    }

    const token = jwt.sign(
      {
        sub: userSub,
        projectId,
        visibility,
        purpose: 'published-auth-handoff',
        exp: Math.floor(Date.now() / 1000) + PUBLISHED_AUTH_HANDOFF_TTL_SECONDS,
        iat: Math.floor(Date.now() / 1000)
      },
      jwtSecret,
      { algorithm: 'HS256' }
    );

    // The Worker will validate this handoff before setting a host-only cookie.
    res.setHeader('Cache-Control', 'private, no-store');
    res.redirect(addPublishedAuthHandoff(safeReturnTo, token));

  } catch (error: any) {
    console.error('[PublishedAuth] ❌ Error:', error);
    res.status(500).json({ error: 'Internal error' });
  }
}
