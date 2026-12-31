import type { NextApiRequest, NextApiResponse } from "next";

export default function heartbeatHandler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).end();
  }

  res.setHeader("Cache-Control", "private, no-store");
  return res.status(204).end();
}
