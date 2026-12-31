import type { Request, Response } from 'express';
import axios from 'axios';
import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { syncSupabaseCustomDomain } from '../services/supabase/ProjectSupabaseService.js';

type Environment = 'dev' | 'prod';

interface CloudflareConfig {
  environment: Environment;
  apiToken: string;
  zoneId: string;
  accountId: string;
  kvNamespaceId: string;
  staticDomain: string;
  cnameTarget: string;
}

const ENVIRONMENT_DOMAINS: Record<Environment, { main: string; static: string; live: string }> = {
  dev: { main: 'devbuilder.example.com', static: 'devsites.example.com', live: 'devrunner.example.com' },
  prod: { main: 'builder.example.com', static: 'sites.example.com', live: 'runner.example.com' }
};

function config(): CloudflareConfig {
  const environment = (process.env.BUMPAI_ENVIRONMENT || '').toLowerCase();
  if (environment !== 'dev' && environment !== 'prod') throw new Error('Cloudflare environment is invalid');
  const expected = ENVIRONMENT_DOMAINS[environment];
  const staticDomain = (process.env.PUBLISHED_DOMAIN || process.env.PREVIEW_DOMAIN || '').toLowerCase();
  if (staticDomain !== expected.static) throw new Error('Cloudflare static-domain environment fence failed');

  const apiToken = process.env.CLOUDFLARE_API_TOKEN || '';
  const zoneId = process.env.CLOUDFLARE_ZONE_ID || '';
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || '';
  const kvNamespaceId = process.env.CLOUDFLARE_KV_NAMESPACE_ID || '';
  if (apiToken.length < 20 || !zoneId || !accountId || !kvNamespaceId) {
    throw new Error('Cloudflare custom-hostname configuration is incomplete');
  }
  return { environment, apiToken, zoneId, accountId, kvNamespaceId, staticDomain, cnameTarget: customDomainCnameTarget(staticDomain) };
}

export function customDomainCnameTarget(staticDomain: string): string {
  return `router.${staticDomain}`;
}

function normalizeCustomerDomain(value: unknown, environment: Environment): string | null {
  if (typeof value !== 'string' || value.length > 253 || /[\u0000-\u0020/@:\\]/.test(value)) return null;
  const withoutDot = value.trim().toLowerCase().replace(/\.$/, '');
  const ascii = domainToASCII(withoutDot);
  if (!ascii || isIP(ascii) || ascii.includes('..')) return null;
  const labels = ascii.split('.');
  if (labels.length < 2 || labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  const tld = labels.at(-1) || '';
  if (tld.length < 2 || ['local', 'localhost', 'internal', 'test', 'invalid', 'example'].includes(tld)) return null;
  const owned = Object.values(ENVIRONMENT_DOMAINS).flatMap((entry) => [entry.main, entry.static, entry.live]);
  if (owned.some((domain) => ascii === domain || ascii.endsWith(`.${domain}`))) return null;
  // An environment argument is required so callers cannot normalize before the environment fence.
  if (!ENVIRONMENT_DOMAINS[environment]) return null;
  return ascii;
}

function headers(configuration: CloudflareConfig) {
  return { Authorization: `Bearer ${configuration.apiToken}`, 'Content-Type': 'application/json' };
}

function verificationRecords(result: any): Array<{ type: string; name: string; value: string }> {
  const records: Array<{ type: string; name: string; value: string }> = [];
  if (result?.ownership_verification?.name && result?.ownership_verification?.value) {
    records.push({ type: 'TXT', name: result.ownership_verification.name, value: result.ownership_verification.value });
  }
  for (const record of result?.ssl?.validation_records || []) {
    const name = record.txt_name || record.http_url;
    const value = record.txt_value || record.http_body;
    if (name && value) records.push({ type: 'TXT', name, value });
  }
  return records;
}

function routingRecord(configuration: CloudflareConfig, domain: string, target?: string) {
  return customDomainRoutingRecord(domain, target || configuration.cnameTarget);
}

export function customDomainRoutingRecord(domain: string, target: string) {
  return { type: 'CNAME' as const, name: domain, value: target };
}

async function deleteHostname(configuration: CloudflareConfig, hostnameId: string): Promise<void> {
  try {
    await axios.delete(
      `https://api.cloudflare.com/client/v4/zones/${configuration.zoneId}/custom_hostnames/${encodeURIComponent(hostnameId)}`,
      { headers: headers(configuration) }
    );
  } catch (error: any) {
    if (error?.response?.status !== 404) throw error;
  }
}

async function deleteMapping(configuration: CloudflareConfig, domain: string): Promise<void> {
  try {
    await axios.delete(
      `https://api.cloudflare.com/client/v4/accounts/${configuration.accountId}/storage/kv/namespaces/${configuration.kvNamespaceId}/values/${encodeURIComponent(domain)}`,
      { headers: headers(configuration) }
    );
  } catch (error: any) {
    if (error?.response?.status !== 404) throw error;
  }
}

export async function addDomain(req: Request, res: Response) {
  // Project access is established by the route middleware.
  const project = (req as any).project;
  try {
    const configuration = config();
    const domain = normalizeCustomerDomain(req.body?.domain, configuration.environment);
    if (!domain) return res.status(400).json({ error: 'A valid customer domain is required' });
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (!project.publishedUrl || project.publishedEnvironment !== configuration.environment) {
      return res.status(409).json({ error: 'Publish this project before connecting a custom domain' });
    }

    const existingOwner = await ProjectMetadata
      .findOne({ customDomain: domain, _id: { $ne: project._id } })
      .select('_id')
      .lean();
    if (existingOwner) return res.status(409).json({ error: 'This domain is already connected to another project' });

    if (project.customDomain === domain &&
        project.customDomainEnvironment === configuration.environment &&
        project.cloudflareZoneId === configuration.zoneId &&
        project.cloudflareHostnameId) {
      return res.json({
        success: true,
        domain,
        status: project.customDomainStatus,
        authentication: project.customDomainStatus === 'active' ? await syncSupabaseCustomDomain(project) : undefined,
        verification: project.customDomainVerification || [],
        routing: routingRecord(configuration, domain, project.customDomainCnameTarget),
      });
    }
    if (project.customDomain) return res.status(409).json({ error: 'Remove the existing custom domain before adding another' });

    let hostnameId: string | undefined;
    let mappingCreated = false;
    try {
      const response = await axios.post(
        `https://api.cloudflare.com/client/v4/zones/${configuration.zoneId}/custom_hostnames`,
        { hostname: domain, ssl: { method: 'txt', type: 'dv' } },
        { headers: headers(configuration) }
      );
      if (!response.data?.success || !response.data?.result?.id) throw new Error('Cloudflare hostname creation failed');
      hostnameId = response.data.result.id;
      const verification = verificationRecords(response.data.result);

      await axios.put(
        `https://api.cloudflare.com/client/v4/accounts/${configuration.accountId}/storage/kv/namespaces/${configuration.kvNamespaceId}/values/${encodeURIComponent(domain)}`,
        JSON.stringify({
          environment: configuration.environment,
          projectId: project.aiProjectId.toString(),
          zoneId: configuration.zoneId
        }),
        { headers: headers(configuration) }
      );
      mappingCreated = true;

      project.customDomain = domain;
      project.customDomainStatus = 'pending';
      project.customDomainEnvironment = configuration.environment;
      project.cloudflareZoneId = configuration.zoneId;
      project.cloudflareHostnameId = hostnameId;
      project.customDomainCnameTarget = configuration.cnameTarget;
      project.customDomainVerification = verification;
      await project.save();

      return res.json({
        success: true,
        domain,
        status: 'pending',
        verification,
        routing: routingRecord(configuration, domain, project.customDomainCnameTarget),
      });
    } catch (error: any) {
      if (mappingCreated) await deleteMapping(configuration, domain).catch(() => undefined);
      if (hostnameId) await deleteHostname(configuration, hostnameId).catch(() => undefined);
      if (error?.code === 11000) throw error;
      throw new Error('Custom domain registration failed');
    }
  } catch (error: any) {
    if (error?.code === 11000) return res.status(409).json({ error: 'This domain is already connected to another project' });
    return res.status(500).json({ error: 'Failed to register custom domain' });
  }
}

export async function getDomainStatus(req: Request, res: Response) {
  const project = (req as any).project;
  try {
    const configuration = config();
    if (!project?.customDomain ||
        project.customDomainEnvironment !== configuration.environment ||
        project.cloudflareZoneId !== configuration.zoneId) {
      return res.status(404).json({ error: 'Domain configuration not found' });
    }
    // Account-owned test domains can be routed directly by a managed Worker
    // route and KV entry. They have no Cloudflare-for-SaaS hostname object,
    // but remain a stable one-domain-to-one-project binding.
    if (!project.cloudflareHostnameId && project.customDomainStatus === 'active') {
      return res.json({
        success: true,
        domain: project.customDomain,
        status: 'active',
        authentication: await syncSupabaseCustomDomain(project),
        verification: project.customDomainVerification || [],
        routing: routingRecord(configuration, project.customDomain, project.customDomainCnameTarget),
      });
    }
    if (!project.cloudflareHostnameId) {
      return res.status(404).json({ error: 'Domain configuration not found' });
    }
    const response = await axios.get(
      `https://api.cloudflare.com/client/v4/zones/${configuration.zoneId}/custom_hostnames/${encodeURIComponent(project.cloudflareHostnameId)}`,
      { headers: headers(configuration) }
    );
    if (!response.data?.success) throw new Error('Cloudflare status lookup failed');
    const status = response.data.result?.status;
    const sslStatus = response.data.result?.ssl?.status;
    project.customDomainStatus = status === 'active' && sslStatus === 'active'
      ? 'active'
      : ['moved', 'deleted'].includes(status) ? 'none'
        : ['pending', 'initializing'].includes(status) || ['pending_validation', 'validating'].includes(sslStatus)
          ? 'pending'
          : 'failed';
    const verification = verificationRecords(response.data.result);
    if (verification.length) project.customDomainVerification = verification;
    await project.save();
    return res.json({
      success: true,
      domain: project.customDomain,
      status: project.customDomainStatus,
      authentication: project.customDomainStatus === 'active' ? await syncSupabaseCustomDomain(project) : undefined,
      verification: project.customDomainVerification || [],
      routing: routingRecord(configuration, project.customDomain, project.customDomainCnameTarget),
    });
  } catch {
    return res.status(500).json({ error: 'Failed to verify domain status' });
  }
}

export async function removeDomain(req: Request, res: Response) {
  const project = (req as any).project;
  try {
    const configuration = config();
    if (!project?.customDomain) return res.status(404).json({ error: 'Project has no custom domain' });
    if (project.customDomainEnvironment !== configuration.environment || project.cloudflareZoneId !== configuration.zoneId) {
      return res.status(409).json({ error: 'Custom domain belongs to a different environment' });
    }

    await deleteMapping(configuration, project.customDomain);
    if (project.cloudflareHostnameId) await deleteHostname(configuration, project.cloudflareHostnameId);

    project.customDomain = undefined;
    project.customDomainStatus = 'none';
    project.customDomainEnvironment = undefined;
    project.cloudflareZoneId = undefined;
    project.cloudflareHostnameId = undefined;
    project.customDomainCnameTarget = undefined;
    project.customDomainVerification = undefined;
    await project.save();
    return res.json({ success: true, message: 'Domain removed successfully' });
  } catch {
    return res.status(500).json({ error: 'Failed to remove custom domain' });
  }
}
