import { NextResponse } from "next/server";
import { isAuthed, setupNeeded, password, isProduction } from "@/lib/auth";
import { cloudConfigured } from "@/lib/server-store";
export const dynamic = "force-dynamic";
export async function GET() {
  return NextResponse.json({
    authed: await isAuthed(),
    setupNeeded: setupNeeded(),
    localPreview: !password() && !isProduction(),
    storage: cloudConfigured() ? "cloud" : "device",
  });
}
