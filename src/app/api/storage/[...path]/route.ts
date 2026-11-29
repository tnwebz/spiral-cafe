import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const BUCKET_NAME =
  process.env.NEXT_PUBLIC_SUPABASE_STORAGE_BUCKET ||
  process.env.SUPABASE_STORAGE_BUCKET ||
  "product-images";

const MIME_TYPES: Record<string, string> = {
  webp: "image/webp",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  svg: "image/svg+xml",
  avif: "image/avif",
};

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  try {
    const { path } = await params;
    if (!path || path.length === 0) {
      return NextResponse.json({ error: "Image path required." }, { status: 400 });
    }

    // Clean up path: e.g. ["product-images", "menu", "file.webp"] -> "menu/file.webp"
    let cleanPath = path.join("/");
    if (cleanPath.startsWith(`${BUCKET_NAME}/`)) {
      cleanPath = cleanPath.slice(BUCKET_NAME.length + 1);
    }

    const { data, error } = await supabaseAdmin.storage
      .from(BUCKET_NAME)
      .download(cleanPath);

    if (error || !data) {
      console.warn(`[Storage Image Proxy] Object not found: ${cleanPath}`, error);
      return NextResponse.json({ error: "Image not found." }, { status: 404 });
    }

    const ext = cleanPath.split(".").pop()?.toLowerCase() || "webp";
    const contentType = data.type || MIME_TYPES[ext] || "image/webp";
    const arrayBuffer = await data.arrayBuffer();

    return new Response(arrayBuffer, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=31536000, immutable",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (err: any) {
    console.error("[Storage Image Proxy Error]:", err);
    return NextResponse.json({ error: "Failed to load image." }, { status: 500 });
  }
}
