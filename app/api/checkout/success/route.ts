import { NextResponse } from "next/server";
import { stripe } from "@/lib/stripe";
import {
  fetchVendorIdMap,
  findVendorRecordIdBySlug,
  updateAirtableRecords,
} from "@/lib/airtable";

export const dynamic = "force-dynamic";

// Post-checkout confirmation. Stripe redirects here with the session id; we
// verify the session is paid directly against Stripe (server-side, using the
// secret key) and promote the listing to Featured — then send the buyer to
// their listing. This makes the upgrade reliable on redirect, independent of
// webhook delivery. (The webhook still handles cancellations/renewals.)
export async function GET(req: Request) {
  const origin =
    req.headers.get("origin") ||
    (process.env.NEXT_PUBLIC_SITE_URL ?? "https://oohsource.com");
  const url = new URL(req.url);
  const sessionId = (url.searchParams.get("session_id") || "").trim();

  const fail = (path: string) => NextResponse.redirect(`${origin}${path}`, 303);

  if (!stripe || !sessionId) return fail("/pricing?checkout=error");

  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    const paid =
      session.payment_status === "paid" ||
      session.payment_status === "no_payment_required" ||
      session.status === "complete";
    const slug = String(
      session.client_reference_id || session.metadata?.slug || ""
    ).trim();

    if (paid && slug) {
      // Resolve via the bulk map, falling back to a targeted lookup so a
      // freshly-created listing still provisions (same fix as the webhook).
      let id: string | null = null;
      try {
        id = (await fetchVendorIdMap())[slug] ?? null;
      } catch (e) {
        console.error("[oohsource] success: idMap failed, falling back:", e);
      }
      if (!id) id = await findVendorRecordIdBySlug(slug);
      if (id) {
        await updateAirtableRecords([
          { id, fields: { Tier: "Featured", Verified: true } },
        ]);
      } else {
        console.error(
          `[oohsource] success: PAID BUT NOT PROVISIONED — slug "${slug}" not found`
        );
      }
      return fail(`/directory/${slug}?featured=1`);
    }
    return fail(slug ? `/directory/${slug}` : "/pricing?checkout=incomplete");
  } catch (e) {
    console.error("[oohsource] checkout success confirm error:", e);
    return fail("/pricing?checkout=error");
  }
}
