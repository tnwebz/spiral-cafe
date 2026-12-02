import { NextRequest, NextResponse } from "next/server";
import { getAllMenuItems, createMenuItem } from "@/lib/db";
import { requireAdminAuth } from "@/lib/auth";

export async function GET() {
  try {
    const items = await getAllMenuItems();
    return NextResponse.json({ success: true, items });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || "Failed to fetch menu items." },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const authError = await requireAdminAuth(req, "ADMIN");
  if (authError) return authError;

  try {
    const body = await req.json();
    const {
      name,
      description = "",
      price,
      originalPrice,
      categoryId,
      categoryName,
      dietType = "non-veg",
      badge = "none",
      rating = 4.8,
      reviewsCount = 100,
      image,
      storagePath,
      cloudinaryPublicId,
      available = true,
      variants,
      adminUser = "admin",
    } = body;

    const cleanVariants = Array.isArray(variants)
      ? variants
          .filter((v: any) => v && String(v.name || "").trim() && !isNaN(Number(v.price)))
          .map((v: any, idx: number) => ({
            id: String(v.id || `var_${Date.now()}_${idx}`),
            name: String(v.name).trim(),
            price: Number(v.price),
          }))
      : undefined;

    const effectivePrice =
      typeof price === "number" && price > 0
        ? price
        : cleanVariants && cleanVariants.length > 0
        ? Math.min(...cleanVariants.map((v: any) => v.price))
        : Number(price) || 0;

    if (!name || isNaN(effectivePrice) || effectivePrice <= 0 || !categoryId) {
      return NextResponse.json(
        { success: false, error: "Name, valid price (or varieties), and category are required." },
        { status: 400 }
      );
    }

    const newItem = await createMenuItem(
      {
        name: name.trim(),
        description: description.trim(),
        price: effectivePrice,
        originalPrice: originalPrice ? Number(originalPrice) : undefined,
        categoryId,
        categoryName: categoryName || categoryId,
        dietType,
        badge,
        rating: Number(rating) || 4.8,
        reviewsCount: Number(reviewsCount) || 100,
        image: image || "https://images.unsplash.com/photo-1555396273-367ea4eb4db5?w=600&auto=format&fit=crop&q=80",
        storagePath: storagePath || cloudinaryPublicId,
        cloudinaryPublicId: storagePath || cloudinaryPublicId,
        available: Boolean(available),
        variants: cleanVariants && cleanVariants.length > 0 ? cleanVariants : undefined,
      },
      adminUser
    );

    return NextResponse.json({ success: true, item: newItem }, { status: 201 });
  } catch (err: any) {
    console.error("Menu item creation error:", err);
    return NextResponse.json(
      { success: false, error: err.message || "Failed to create menu item." },
      { status: 400 }
    );
  }
}
