import { NextRequest, NextResponse } from "next/server";

export async function GET(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  if (!/^[a-f0-9]{32}$/.test(code)) return new Response("Invalid referral link", { status: 404 });
  const response = new NextResponse(null, { status: 303, headers: {
    Location: "/auth/login?screen_hint=signup&returnTo=%2Fdashboard",
    "Cache-Control": "private, no-store",
  } });
  if (!/^[a-f0-9]{32}$/.test(request.cookies.get("bump_referral")?.value ?? "")) {
    response.cookies.set("bump_referral", code, {
      path: "/", sameSite: "lax", secure: request.nextUrl.protocol === "https:", maxAge: 30 * 86400,
    });
  }
  return response;
}
