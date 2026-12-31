import { AppAuthRequest, AppSession, AppUser } from "./store.js";
import { emailAddress, sessionUser } from "./accounts.js";
import { opaqueToken, tokenHash, validOpaque } from "./policy.js";

interface LinkContext {
  projectId: string;
  method: "google" | "bump";
  callback: string;
  challenge: string;
  bearer: string | undefined;
  recentLoginMinutes: number;
}

async function currentAccount(ctx: LinkContext) {
  const user = await sessionUser(ctx.projectId, ctx.bearer);
  if (user.isAnonymous || !user.emailVerifiedAt)
    throw new Error("Verify your project account email before linking a sign-in method.");
  const sessionHash = tokenHash(ctx.bearer!);
  const session = await AppSession.findOne({
    projectId: ctx.projectId, userId: user._id, tokenHash: sessionHash,
    expiresAt: { $gt: new Date() },
  });
  const earliest = Date.now() - ctx.recentLoginMinutes * 60_000;
  if (!session?.authenticatedAt || !(new Date(session.authenticatedAt).getTime() >= earliest))
    throw new Error("Sign in again with your existing method before linking another.");
  return { user, sessionHash };
}

export async function beginProviderLink(ctx: LinkContext) {
  if (!validOpaque(ctx.challenge)) throw new Error("Invalid link challenge.");
  const { user, sessionHash } = await currentAccount(ctx);
  if (user.methods.includes(ctx.method)) throw new Error("This sign-in method is already linked.");
  const linkTicket = opaqueToken();
  await AppAuthRequest.create({
    projectId: ctx.projectId, userId: user._id, tokenHash: tokenHash(linkTicket),
    phase: `link-${ctx.method}`, callback: ctx.callback, challenge: ctx.challenge, sessionHash,
    credentialRevision: user.credentialRevision || 0, expiresAt: new Date(Date.now() + 600_000),
  });
  return { linkTicket };
}

export async function finishProviderLink(ctx: LinkContext, ticket: unknown, identity: { email: string; subject: string }) {
  if (!validOpaque(ticket)) throw new Error("Invalid account link.");
  const { user, sessionHash } = await currentAccount(ctx);
  const revision = user.credentialRevision || 0;
  const intent = await AppAuthRequest.findOneAndDelete({
    projectId: ctx.projectId, userId: user._id, tokenHash: tokenHash(ticket),
    phase: `link-${ctx.method}`, callback: ctx.callback, challenge: ctx.challenge, sessionHash,
    credentialRevision: revision, expiresAt: { $gt: new Date() },
  });
  if (!intent) throw new Error("The account link expired or your session changed. Start again in Account settings.");
  if (emailAddress(identity.email) !== user.email)
    throw new Error("Choose the provider account that uses your verified project email.");

  const field = ctx.method === "google" ? "googleSubject" : "bumpSubject";
  try {
    const updated = await AppUser.findOneAndUpdate({
      projectId: ctx.projectId, _id: user._id, email: user.email, emailVerifiedAt: user.emailVerifiedAt,
      suspendedAt: null, [field]: null,
      $or: [{ credentialRevision: revision }, ...(revision === 0 ? [{ credentialRevision: { $exists: false } }] : [])],
    }, {
      $set: { [field]: identity.subject, methods: [...new Set([...user.methods, ctx.method])], credentialRevision: revision + 1 },
    }, { returnDocument: "after" });
    if (!updated) throw new Error("Your sign-in methods changed. Sign in again to review them.");
    return updated;
  } catch (error: any) {
    if (error.code === 11000 || error.code === "23505")
      throw new Error("That provider account already belongs to another project account.");
    throw error;
  }
}
