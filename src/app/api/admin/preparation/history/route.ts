import { NextRequest, NextResponse } from "next/server";
import { verifyAdminSession } from "@/lib/auth";
import {
  getPreparationPermissions,
  getPreparationHistory,
  getPreparationAnalytics,
  getPreparationAuditLogs,
} from "@/lib/preparation";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const session = await verifyAdminSession(req);
  if (!session.authenticated) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }

  const perms = getPreparationPermissions(session.role);
  if (!perms.canView) {
    return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 });
  }

  try {
    const url = new URL(req.url);
    const fromDate = url.searchParams.get("fromDate") || undefined;
    const toDate = url.searchParams.get("toDate") || undefined;
    const categoryId = url.searchParams.get("categoryId") || undefined;
    const itemId = url.searchParams.get("itemId") || undefined;
    const registerId = url.searchParams.get("registerId") || undefined;

    const [history, analytics, auditLogs] = await Promise.all([
      getPreparationHistory({ fromDate, toDate, categoryId, itemId }),
      getPreparationAnalytics({ fromDate, toDate, categoryId, itemId }),
      perms.canViewAudit ? getPreparationAuditLogs({ registerId, itemId, limit: 100 }) : Promise.resolve([]),
    ]);

    return NextResponse.json(
      {
        success: true,
        ...history,
        analytics,
        auditLogs,
      },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || "Failed to load preparation history" },
      { status: 500 }
    );
  }
}
