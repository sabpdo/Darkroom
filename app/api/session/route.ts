import { NextResponse } from "next/server";
import {
  claimAvailable, currentUser, emailVerificationRequired, localPreview,
  mailConfigured, setupNeeded, signupMode,
} from "@/lib/auth";
import { accountStoreAvailable, publicUser } from "@/lib/accounts";
import { cloudConfigured } from "@/lib/server-store";
export const dynamic = "force-dynamic";
/* Signed-out callers only learn what the login screen needs. Storage
 * mode and account details are disclosed only to the signed-in account. */
export async function GET() {
  const user = await currentUser();
  const base = {
    authed: Boolean(user),
    user: user ? publicUser(user) : null,
    claimAvailable: await claimAvailable(),
    setupNeeded: setupNeeded(),
    localPreview: localPreview(),
    signupMode: signupMode(),
    emailVerificationRequired: emailVerificationRequired(),
    passwordResetAvailable: mailConfigured(),
  };
  /* Account state must never sit in a shared/browser cache: without an
   * explicit header Vercel serves these as public, max-age=0. */
  const noStore = { headers: { "Cache-Control": "private, no-store" } };
  if (!user) return NextResponse.json(base, noStore);
  return NextResponse.json({
    ...base,
    storage: cloudConfigured() ? "cloud" : accountStoreAvailable() ? "account" : "device",
  }, noStore);
}
