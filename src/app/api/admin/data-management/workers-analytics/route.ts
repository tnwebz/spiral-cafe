import { NextRequest, NextResponse } from "next/server";
import { requireAdminAuth } from "@/lib/auth";
import { fetchWorkersAnalytics } from "@/lib/cloudflare/analytics";

export async function GET(req: NextRequest) {
  // 1. Authenticate with Administrator privileges (also accepts spiral_dm_token)
  const authErr = await requireAdminAuth(req, "ADMIN");
  if (authErr) return authErr;

  try {
    const { searchParams } = new URL(req.url);
    const period = searchParams.get("period") || "24h";
    const worker = searchParams.get("worker") || "spiral-cafe2";
    const customStart = searchParams.get("customStart") || undefined;
    const customEnd = searchParams.get("customEnd") || undefined;

    const analytics = await fetchWorkersAnalytics({
      period,
      worker,
      customStart,
      customEnd,
    });

    return NextResponse.json(analytics);
  } catch (err: any) {
    console.error("Workers Analytics route error:", err);
    return NextResponse.json(
      {
        success: false,
        error: err.message || "Failed to retrieve Cloudflare Workers telemetry.",
      },
      { status: 500 }
    );
  }
}
