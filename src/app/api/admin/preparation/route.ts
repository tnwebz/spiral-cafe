import { NextRequest, NextResponse } from "next/server";
import { verifyAdminSession } from "@/lib/auth";
import { getKolkataDateString } from "@/types/inventory";
import {
  getPreparationPermissions,
  getPreparationRegisterByDate,
  savePreparationDraft,
  closePreparationRegister,
  correctClosedPreparationEntry,
  reconcilePreparationConflict,
} from "@/lib/preparation";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const session = await verifyAdminSession(req);
  if (!session.authenticated) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const perms = getPreparationPermissions(session.role);
  if (!perms.canView) {
    return NextResponse.json(
      { success: false, error: "Forbidden" },
      { status: 403 }
    );
  }

  try {
    const url = new URL(req.url);
    const date = url.searchParams.get("date") || getKolkataDateString();
    const data = await getPreparationRegisterByDate(date, {
      name: session.user || "Staff",
      role: session.role || "ADMIN",
    });

    return NextResponse.json(
      {
        success: true,
        permissions: perms,
        actor: { name: session.user || "Staff", role: session.role || "ADMIN" },
        ...data,
      },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || "Failed to load preparation register" },
      { status: 500, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  }
}

export async function PUT(req: NextRequest) {
  const session = await verifyAdminSession(req);
  if (!session.authenticated) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const perms = getPreparationPermissions(session.role);
  if (!perms.canEditDraft) {
    return NextResponse.json(
      { success: false, error: "Forbidden: you do not have permission to edit preparation drafts." },
      { status: 403 }
    );
  }

  try {
    const body = await req.json();
    const date = body.date || getKolkataDateString();
    const result = await savePreparationDraft(
      date,
      {
        shift: body.shift,
        head_chef: body.head_chef,
        notes: body.notes,
        entries: body.entries || [],
      },
      {
        name: session.user || "Staff",
        role: session.role || "ADMIN",
      }
    );

    return NextResponse.json(
      { success: true, ...result },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || "Failed to save preparation draft" },
      { status: 400, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  }
}

export async function POST(req: NextRequest) {
  const session = await verifyAdminSession(req);
  if (!session.authenticated) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const perms = getPreparationPermissions(session.role);
  const actor = {
    name: session.user || "Staff",
    role: session.role || "ADMIN",
  };

  try {
    const body = await req.json();
    const action = body.action as string;
    const date = body.date || getKolkataDateString();

    if (action === "CLOSE") {
      if (!perms.canCloseDay) {
        return NextResponse.json(
          { success: false, error: "Forbidden: you do not have permission to close preparation registers." },
          { status: 403 }
        );
      }
      const res = await closePreparationRegister(
        date,
        {
          shift: body.shift,
          head_chef: body.head_chef,
          notes: body.notes,
          entries: body.entries,
        },
        actor
      );
      return NextResponse.json(
        { success: true, ...res },
        { headers: { "Cache-Control": "no-store, max-age=0" } }
      );
    }

    if (action === "CORRECT") {
      if (!perms.canCorrectClosed) {
        return NextResponse.json(
          { success: false, error: "Forbidden: only Admins can perform authorized historical corrections." },
          { status: 403 }
        );
      }
      const res = await correctClosedPreparationEntry(
        date,
        {
          item_id: body.item_id,
          opening_qty: body.opening_qty,
          prepared_qty: body.prepared_qty,
          used_qty: body.used_qty,
          wastage_qty: body.wastage_qty,
          prepared_by: body.prepared_by,
          checked_by: body.checked_by,
          reason: body.reason,
          allowNegative: Boolean(body.allowNegative),
        },
        actor
      );
      return NextResponse.json(
        { success: true, ...res },
        { headers: { "Cache-Control": "no-store, max-age=0" } }
      );
    }

    if (action === "RECONCILE_CONFLICT") {
      if (!perms.canCorrectClosed && !perms.canEditDraft) {
        return NextResponse.json(
          { success: false, error: "Forbidden: insufficient permissions to reconcile opening balance conflicts." },
          { status: 403 }
        );
      }
      const res = await reconcilePreparationConflict(date, actor);
      return NextResponse.json(
        { success: true, ...res },
        { headers: { "Cache-Control": "no-store, max-age=0" } }
      );
    }

    return NextResponse.json(
      { success: false, error: "Unsupported preparation action" },
      { status: 400 }
    );
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || "Preparation action failed" },
      { status: 400, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  }
}
