import { NextRequest, NextResponse } from "next/server";
import { getOrderById, updateOrderStatus, OrderStatus } from "@/lib/db";
import { verifyAdminSession } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabase/admin";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const order = await getOrderById(id);

    if (!order) {
      return NextResponse.json(
        { success: false, error: "Order not found." },
        { status: 404 }
      );
    }

    // Customer Session Isolation Guard:
    // Check if the requester is the session owner or an authenticated admin
    const { searchParams } = new URL(req.url);
    const clientSessionId =
      searchParams.get("sessionId") ||
      req.headers.get("x-customer-session-id") ||
      req.headers.get("x-session-id");

    const adminSession = await verifyAdminSession(req);

    if (!adminSession.authenticated) {
      if (!clientSessionId || clientSessionId !== order.customerSessionId) {
        return NextResponse.json(
          {
            success: false,
            error: "Forbidden. You do not have permission to access this order record.",
          },
          { status: 403 }
        );
      }
    }

    return NextResponse.json({ success: true, order });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: "Failed to fetch order." },
      { status: 500 }
    );
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return PATCH(req, context);
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const order = await getOrderById(id);

    if (!order) {
      return NextResponse.json(
        { success: false, error: "Order not found." },
        { status: 404 }
      );
    }

    const adminSession = await verifyAdminSession(req);
    const { searchParams } = new URL(req.url);
    const clientSessionId =
      searchParams.get("sessionId") ||
      req.headers.get("x-customer-session-id") ||
      req.headers.get("x-session-id");

    // Must be either an authenticated admin or the session owner
    if (!adminSession.authenticated) {
      if (!clientSessionId || clientSessionId !== order.customerSessionId) {
        return NextResponse.json(
          {
            success: false,
            error: "Forbidden. You do not have permission to update this order.",
          },
          { status: 403 }
        );
      }
    }

    const body = await req.json().catch(() => ({}));
    const { status, reason, notes, paymentStatus, paymentMethod } = body;

    if (!status && !paymentStatus) {
      return NextResponse.json(
        { success: false, error: "Status or paymentStatus is required." },
        { status: 400 }
      );
    }

    // Non-admin can ONLY cancel pending orders
    if (!adminSession.authenticated) {
      if (status !== "CANCELLED" || order.status !== "PENDING") {
        return NextResponse.json(
          {
            success: false,
            error: "Only administrators can perform this order status change.",
          },
          { status: 403 }
        );
      }
    }

    const actor = adminSession.authenticated
      ? adminSession.role === "KITCHEN"
        ? "kitchen"
        : "admin"
      : "system";
    const actorName = adminSession.authenticated ? adminSession.user || "admin" : "customer";

    let updatedOrder = order;

    // Update status if different from current status
    if (status && order.status !== status) {
      updatedOrder = await updateOrderStatus(order.id, status as OrderStatus, actor, actorName);
    }

    // If payment status is provided or order is completed by admin with paymentStatus PAID
    const nowIso = new Date().toISOString();
    const orderUpdates: any = {};

    if (paymentStatus) {
      orderUpdates.payment_status = paymentStatus;
      if (paymentStatus === "PAID") {
        orderUpdates.paid_at = nowIso;
        orderUpdates.payment_method = paymentMethod || order.paymentMethod || "CASH";
      }
    }

    // If reason or additional note is provided, update notes in Supabase
    if (reason || notes) {
      const extraNote = reason ? `[CANCEL_REASON:${reason.trim()}]` : `[NOTE:${notes.trim()}]`;
      const baseNotes = updatedOrder.notes || "";
      const combinedNotes = baseNotes.includes(extraNote) ? baseNotes : (baseNotes ? `${baseNotes} ${extraNote}` : extraNote);
      orderUpdates.notes = combinedNotes;
    }

    if (Object.keys(orderUpdates).length > 0) {
      orderUpdates.updated_at = nowIso;
      try {
        await supabaseAdmin
          .from("orders")
          .update(orderUpdates)
          .eq("id", order.id);

        if (orderUpdates.notes) updatedOrder.notes = orderUpdates.notes;
        if (orderUpdates.payment_status) updatedOrder.paymentStatus = orderUpdates.payment_status;
        if (orderUpdates.payment_method) updatedOrder.paymentMethod = orderUpdates.payment_method;
        if (orderUpdates.paid_at) updatedOrder.paidAt = orderUpdates.paid_at;
      } catch (patchErr) {
        console.warn("Failed to update extra order fields in Supabase:", patchErr);
      }
    }

    // Record payment audit if payment is confirmed as PAID
    if (paymentStatus === "PAID" && order.paymentStatus !== "PAID") {
      try {
        const txnId = `CASH-PRV-${Date.now().toString().slice(-6)}`;
        await supabaseAdmin.from("payments" as any).insert({
          order_id: order.id,
          provider: paymentMethod === "ONLINE" ? "EDC_PAYMENT_MACHINE" : "CASH_COUNTER",
          provider_order_id: order.orderNumber,
          provider_payment_id: txnId,
          amount: order.grandTotal,
          currency: "INR",
          status: "COMPLETED",
          payment_method: paymentMethod || "CASH",
          metadata: {
            amountReceived: order.grandTotal,
            confirmedBy: actorName,
            confirmedAt: nowIso,
            tableNumber: order.tableNumber,
            orderType: order.orderType,
          },
        });
      } catch (payAuditErr) {
        console.warn("Payment audit record warning:", payAuditErr);
      }
    }

    // Release table if order was cancelled and held a floor table
    if (
      status === "CANCELLED" &&
      order.tableNumber &&
      order.tableNumber !== "TAKEAWAY" &&
      order.tableNumber !== "COUNTER" &&
      order.tableNumber !== "GIVE ON COUNTER"
    ) {
      try {
        const { data: tableData } = await supabaseAdmin
          .from("restaurant_tables" as any)
          .select("*")
          .eq("table_number", order.tableNumber)
          .maybeSingle();

        if (tableData && (tableData as any).active_order_id === order.id) {
          await supabaseAdmin
            .from("restaurant_tables" as any)
            .update({
              status: "AVAILABLE",
              active_order_id: null,
              updated_at: new Date().toISOString(),
            })
            .eq("table_number", order.tableNumber);
        }
      } catch (tableErr) {
        console.warn("Error updating table status after cancellation:", tableErr);
      }
    }

    return NextResponse.json({ success: true, order: updatedOrder });
  } catch (err: any) {
    console.error("Error updating order status:", err);
    return NextResponse.json(
      { success: false, error: err.message || "Failed to update order status." },
      { status: 500 }
    );
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const order = await getOrderById(id);

    if (!order) {
      return NextResponse.json(
        { success: false, error: "Order not found." },
        { status: 404 }
      );
    }

    const adminSession = await verifyAdminSession(req);
    if (!adminSession.authenticated) {
      return NextResponse.json(
        { success: false, error: "Unauthorized. Admin authentication required." },
        { status: 401 }
      );
    }

    // Cancel order rather than destructive deletion
    const updatedOrder = await updateOrderStatus(order.id, "CANCELLED", "admin", adminSession.user || "admin");
    return NextResponse.json({ success: true, order: updatedOrder });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || "Failed to cancel order." },
      { status: 500 }
    );
  }
}
