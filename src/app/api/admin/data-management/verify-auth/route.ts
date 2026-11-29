import { NextRequest, NextResponse } from "next/server";
import { verifyAdminPasswordServer, signDataManagementToken } from "@/lib/data-management";
import { checkRateLimit, getClientIp } from "@/lib/rateLimiter";
import { signAdminTokenAsync } from "@/lib/auth";

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  // Rate limit: max 10 attempts per minute
  const rate = checkRateLimit(`dm-auth:${ip}`, 10, 60000);
  if (!rate.allowed) {
    return NextResponse.json(
      {
        success: false,
        error: `Too many password verification attempts. Please wait ${rate.resetSeconds} seconds.`,
      },
      { status: 429 }
    );
  }

  try {
    const body = await req.json();
    const { password } = body;

    if (!password) {
      return NextResponse.json(
        { success: false, error: "Administrator password is required." },
        { status: 400 }
      );
    }

    const isValid = await verifyAdminPasswordServer(password);
    if (!isValid) {
      return NextResponse.json(
        { success: false, error: "Incorrect administrator password or PIN." },
        { status: 401 }
      );
    }

    // Generate both short-lived Data Management token and elevated Admin session token
    const token = await signDataManagementToken("Admin Manager");
    const adminToken = await signAdminTokenAsync("Admin Manager", "ADMIN");

    const res = NextResponse.json({
      success: true,
      message: "Authorization verified.",
    });

    const isSecure = req.url.startsWith("https") || process.env.NODE_ENV === "production";

    // 1. Short-lived Data Management token (15 mins)
    res.cookies.set("spiral_dm_token", token, {
      httpOnly: true,
      secure: isSecure,
      sameSite: "lax",
      path: "/",
      maxAge: 15 * 60, // 15 minutes
    });

    // 2. Full Admin session token (24 hours)
    res.cookies.set("spiral_admin_token", adminToken, {
      httpOnly: true,
      secure: isSecure,
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 24, // 24 hours
    });

    // 3. UI client-readable role
    res.cookies.set("spiral_admin_role", "ADMIN", {
      httpOnly: false,
      secure: isSecure,
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 24,
    });

    return res;
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || "Authentication error." },
      { status: 500 }
    );
  }
}
