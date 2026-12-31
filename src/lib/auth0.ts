import { Auth0Client } from "@auth0/nextjs-auth0/server";
import { isLocalMode } from "../../server/local/config";
import { localAuth } from "./local-auth";

// Retain the SDK interface (including /auth/profile used by useUser) in local mode.
// Local sessions and access tokens are signed; the API still authorizes every request.
export const auth0 = isLocalMode() ? localAuth as unknown as Auth0Client : new Auth0Client({
  domain: process.env.AUTH0_ISSUER_BASE_URL!,
  clientId: process.env.AUTH0_CLIENT_ID!,
  clientSecret: process.env.AUTH0_CLIENT_SECRET!,
  appBaseUrl: process.env.AUTH0_BASE_URL!,
  secret: process.env.AUTH0_SECRET!,
  authorizationParameters: {
    audience: process.env.AUTH0_AUDIENCE,
    scope: "openid profile email offline_access",
  },
  // The browser uses the guarded Pages API endpoint, not the SDK's additional
  // /auth/access-token route.
  enableAccessTokenEndpoint: false,
  tokenRefreshBuffer: 60,
  noContentProfileResponseWhenUnauthenticated: true,
  session: {
    rolling: true,
    inactivityDuration: 60 * 60 * 24 * 7,
    absoluteDuration: 60 * 60 * 24 * 30,
    cookie: {
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
    },
  },
});
