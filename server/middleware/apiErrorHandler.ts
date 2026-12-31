import type { NextFunction, Request, Response } from "express";

type RequestError = Error & { type?: string };

/** Keeps API authentication, body-parser, and unexpected failures on one JSON contract. */
export function apiErrorHandler(
  err: Error,
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (err.name === "UnauthorizedError") {
    return res.status(401).json({ success: false, error: "Invalid or expired token" });
  }

  const requestError = err as RequestError;
  if (requestError.type === "entity.parse.failed") {
    return res.status(400).json({
      success: false,
      error: "Malformed JSON request body",
      code: "MALFORMED_JSON",
    });
  }
  if (requestError.type === "entity.too.large") {
    return res.status(413).json({
      success: false,
      error: "Request body is too large",
      code: "REQUEST_TOO_LARGE",
    });
  }
  if (req.originalUrl.startsWith("/api/")) {
    console.error(`[API] Unhandled ${req.method} ${req.originalUrl} error:`, err);
    return res.status(500).json({
      success: false,
      error: "Internal server error",
      code: "INTERNAL_ERROR",
    });
  }
  return next(err);
}
