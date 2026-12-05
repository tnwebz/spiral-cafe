import { NextRequest, NextResponse } from "next/server";
import { verifyAdminSession } from "@/lib/auth";
import { getKolkataDateString } from "@/types/inventory";
import {
  getPreparationPermissions,
  getPreparationRegisterByDate,
} from "@/lib/preparation";

export const dynamic = "force-dynamic";

function csvCell(val: unknown): string {
  const str = val === null || val === undefined ? "" : String(val);
  return `"${str.replace(/"/g, '""')}"`;
}

export async function GET(req: NextRequest) {
  const session = await verifyAdminSession(req);
  if (!session.authenticated) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }

  const perms = getPreparationPermissions(session.role);
  if (!perms.canPrintExport) {
    return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 });
  }

  try {
    const url = new URL(req.url);
    const date = url.searchParams.get("date") || getKolkataDateString();
    const { register, categories, entries } = await getPreparationRegisterByDate(date);
    const catMap = new Map(categories.map((c) => [c.id, c.name]));

    const lines: string[] = [];
    lines.push("Spiral Cafe - Daily Preparation Register");
    lines.push(
      [
        `Date: ${register.date}`,
        `Day: ${register.day_name}`,
        `Shift: ${register.shift}`,
        `Head Chef: ${register.head_chef || "-"}`,
        `Status: ${register.status}`,
      ]
        .map(csvCell)
        .join(",")
    );
    lines.push("");
    lines.push(
      [
        "Category",
        "No.",
        "Preparation Item",
        "Unit",
        "Opening",
        "Prepared",
        "Used",
        "Wastage",
        "Closing",
        "Prepared by",
        "Checked by",
      ]
        .map(csvCell)
        .join(",")
    );

    for (const cat of categories) {
      const catEntries = entries
        .filter((e) => e.category_id === cat.id)
        .sort((a, b) => a.item_number - b.item_number);
      catEntries.forEach((e, idx) => {
        lines.push(
          [
            catMap.get(e.category_id) || e.category_id,
            idx + 1,
            e.item_name,
            e.unit,
            e.opening_qty ?? "",
            e.prepared_qty ?? "",
            e.used_qty ?? "",
            e.wastage_qty ?? "",
            e.closing_qty ?? "",
            e.prepared_by || "",
            e.checked_by || "",
          ]
            .map(csvCell)
            .join(",")
        );
      });
    }

    const csv = lines.join("\n");
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="preparation-register-${register.date}.csv"`,
        "Cache-Control": "no-store, max-age=0",
      },
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || "Failed to export preparation register" },
      { status: 500 }
    );
  }
}
