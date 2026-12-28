import { NextResponse } from "next/server";
import { claimAvailable, currentUser, localPreview, setupNeeded } from "@/lib/auth";
import { accountStoreAvailable, publicUser } from "@/lib/accounts";
import { cloudConfigured } from "@/lib/server-store";
export const dynamic = "force-dynamic";
export async function GET() {
  const user = await currentUser();
  return NextResponse.json({
    authed: Boolean(user),
    user: user ? publicUser(user) : null,
    claimAvailable: await claimAvailable(),
    setupNeeded: setupNeeded(),
    localPreview: localPreview(),
    storage: cloudConfigured() ? "cloud" : accountStoreAvailable() ? "account" : "device",
  });
}
