import { NextRequest, NextResponse } from "next/server";
import { ensureSchema } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(_req: NextRequest) {
  await ensureSchema();
  return NextResponse.json(
    { error: "passkey_only_registration_enabled" },
    { status: 410 },
  );
}
