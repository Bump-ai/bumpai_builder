import {
  AccessTokenError,
  AccessTokenErrorCode,
} from "@auth0/nextjs-auth0/errors";
import { decode } from "jsonwebtoken";
import type { NextApiRequest, NextApiResponse } from "next";
import { auth0 } from "@/lib/auth0";
import { normalizeAuth0Issuer } from "../../../../server/auth0Config";
import { isLocalMode } from "../../../../server/local/config";

const REAUTHENTICATION_CODES = new Set<string>([
  AccessTokenErrorCode.MISSING_SESSION,
  AccessTokenErrorCode.MISSING_REFRESH_TOKEN,
  AccessTokenErrorCode.FAILED_TO_REFRESH_TOKEN,
]);

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Pragma", "no-cache");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const session = await auth0.getSession(req);
    if (!session?.user) {
      return res.status(401).json({
        error: "Not authenticated",
        message: "No active session found",
      });
    }

    // SDK 4.23 returns the active token and refreshes only when it is expired
    // (or inside tokenRefreshBuffer). Forcing refresh here would unnecessarily
    // require a refresh token while the current access token is still valid.
    const { token, expiresAt } = await auth0.getAccessToken(req, res);

    if (!isLocalMode()) {
      const claims = decode(token);
      // A session cookie can still hold a token from the previous Auth0 domain.
      if (claims && typeof claims === "object" && claims.iss && claims.iss !== normalizeAuth0Issuer()) {
        return res.status(401).json({
          error: "Session needs to be refreshed",
          message: "Please log in again",
          clearSession: true,
        });
      }
    }

    return res.status(200).json({
      token,
      expiresAt,
      user: {
        sub: session.user.sub,
        email: session.user.email,
        name: session.user.name,
      },
    });
  } catch (error: unknown) {
    if (error instanceof AccessTokenError && REAUTHENTICATION_CODES.has(error.code)) {
      console.warn(
        `[Auth/Token] Access token unavailable (${error.code}). User must re-authenticate.`,
      );
      return res.status(401).json({
        error: "Token expired",
        code: "TOKEN_EXPIRED",
        message: "Please log in again",
        clearSession: true,
      });
    }

    console.error("[Auth/Token] Unexpected access-token error:", error);
    return res.status(500).json({
      error: "Internal server error",
      message: "Unable to obtain an access token",
    });
  }
}
