import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import { ProjectSupabaseBinding } from '../../models/ProjectSupabaseBinding.mongoose.js';
import { workspaceSupabaseEnabled, projectDatabaseProvider } from '../project-database-provider.js';
import { NATIVE_DATABASE_MESSAGE, SUPABASE_DISABLED_MESSAGE } from './connector-policy.js';
import { isLocalMode } from '../../local/config.js';
import { supabaseBroker } from './SupabaseBrokerClient.js';

const CONNECT_MESSAGE = 'Connect a healthy Supabase project in Connectors → Supabase → Use Supabase, then send your request again.';
const RECONNECT_MESSAGE = 'Reconnect the Supabase organization for this project in Connectors → Supabase, then send your request again.';

export type GenerationDatabaseMode = 'bump' | 'supabase' | 'supabase-paused';

export function isSupabaseRetry(prompt: string, lastAssistant?: string) {
  return [SUPABASE_DISABLED_MESSAGE, CONNECT_MESSAGE, RECONNECT_MESSAGE].some(message => message === lastAssistant) &&
    /^(?:(?:i (?:enabled|connected|linked) (?:it|supabase)[.,!]?)\s+)?(?:please\s+)?(?:continue|retry|try again|go ahead|resume)\b[.! ]*$/i.test(prompt.trim());
}

/** Detect a direct provider choice before the model can write files or build. */
export function explicitlyRequestsSupabase(prompt: string) {
  return prompt.split(/[.!?\n]+/).some(part => {
    const clause = part.trim();
    if (/\b(?:do not|don’t|don't|never|avoid|without|instead of|rather than|remove)\b[^,;]*\bsupabase\b/i.test(clause) ||
        /\b(?:compare|difference between|what is|how does|how to|should (?:i|we))\b/i.test(clause)) return false;
    return /\b(?:use|using|connect(?: to)?|integrate(?: with)?|set up|enable|choose|prefer|switch to|with|backed by|powered by|add|implement|build)\b[^,;]{0,150}\bsupabase\b/i.test(clause) ||
      /\b(?:database|backend|auth(?:entication)?)\b[^,;]{0,60}(?:\bshould be\b|\bmust be\b|[:=])\s*\bsupabase\b/i.test(clause) ||
      /^(?:please\s+)?supabase(?:\s+(?:backend|database|auth(?:entication)?))?$/i.test(clause);
  });
}

export async function supabaseGenerationPolicy(aiProjectId: string, userId: string | undefined, prompt: string, requestedByControl = false) {
  const requested = requestedByControl || explicitlyRequestsSupabase(prompt);
  const project = await ProjectMetadata.findOne({ aiProjectId, status: { $ne: 'deleted' } }).select('_id workspaceId').lean();
  if (!project) return { mode: 'bump' as const };
  const [provider, enabled, binding] = await Promise.all([
    projectDatabaseProvider(String(project._id)),
    workspaceSupabaseEnabled(String(project.workspaceId)),
    ProjectSupabaseBinding.findOne({ projectId: project._id, workspaceId: project.workspaceId }).select('local').lean(),
  ]);
  const usable = Boolean(binding && (!binding.local || isLocalMode()));
  let mode: GenerationDatabaseMode = 'bump';
  if (provider === 'supabase') mode = enabled && usable && userId ? 'supabase' : 'supabase-paused';
  if (requested && provider === 'bump') return { mode, blocked: NATIVE_DATABASE_MESSAGE };
  if (requested && !enabled) return { mode, blocked: SUPABASE_DISABLED_MESSAGE };
  if (requested && !usable) return { mode, blocked: CONNECT_MESSAGE };
  if (requested && !userId) return { mode, blocked: 'Sign in to use the connected Supabase project.' };
  if (mode === 'supabase' && userId && !binding?.local) {
    try {
      const account = await supabaseBroker<{ status: string }>('status', { projectId: String(project._id), workspaceId: String(project.workspaceId), userId });
      if (account.status !== 'connected') mode = 'supabase-paused';
    } catch { mode = 'supabase-paused'; }
    if (requested && mode === 'supabase-paused') return { mode, blocked: RECONNECT_MESSAGE };
  }
  return { mode };
}
