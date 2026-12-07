import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { stripe } from "@/lib/stripe";
import {
  fetchVendorIdMap,
  findVendorRecordIdBySlug,
  updateAirtableRecords,
} from "@/lib/airtable";
import { activateBoost, deactivateBoost, describePageKey } from "@/lib/boosts";
import { sendPaymentAdminAlert } from "@/lib/email";

export const dynamic = "force-dynamic";

// A boost's active window: one monthly cycle plus a grace margin, re-extended
// on every successful renewal invoice and cleared when the subscription ends.
const BOOST_TTL_MS = 40 * 24 * 60 * 60 * 1000;

// Resolve a vendor record id by slug. Tries the bulk id map first, and falls
// back to a targeted single-record lookup — the bulk map can miss a freshly
// created/submitted listing, which previously left paid customers on Free.
// Returns the record id, or null if the slug truly isn't in Airtable.
async function resolveVendorId(slug: string): Promise<string | null> {
  try {
    const idMap = await fetchVendorIdMap();
    if (idMap[slug]) return idMap[slug];
  } catch (e) {
    console.error("[oohsource] fetchVendorIdMap failed, falling back:", e);
  }
  return findVendorRecordIdBySlug(slug);
}

// Set a listing's Tier. Returns true if a record was found and updated, false
// if the slug couldn't be resolved (so the caller can flag unprovisioned pay).
async function setTier(
  slug: string,
  tier: "Free" | "Featured",
  verified?: boolean
): Promise<boolean> {
  const id = await resolveVendorId(slug);
  if (!id) return false;
  const fields: Record<string, unknown> = { Tier: tier };
  if (verified !== undefined) fields.Verified = verified;
  await updateAirtableRecords([{ id, fields }]);
  return true;
}

// Stripe webhook: on successful checkout, promote the listing to Featured;
// on subscription cancellation, revert it to Free. Requires the raw request
// body for signature verification (STRIPE_WEBHOOK_SECRET).
export async function POST(req: Request) {
  if (!stripe) {
    return NextResponse.json({ error: "not configured" }, { status: 503 });
  }
  const secret = process.env.STRIPE_WEBHOOK_SECRET || "";
  const sig = req.headers.get("stripe-signature") || "";
  const raw = await req.text();

  let event: Stripe.Event;
  try {
    event = secret
      ? stripe.webhooks.constructEvent(raw, sig, secret)
      : (JSON.parse(raw) as Stripe.Event);
  } catch (e) {
    return NextResponse.json(
      { error: `Signature verification failed: ${(e as Error).message}` },
      { status: 400 }
    );
  }

  try {
    if (event.type === "checkout.session.completed") {
      const s = event.data.object as Stripe.Checkout.Session;
      const slug = String(
        s.client_reference_id || s.metadata?.slug || ""
      ).trim();
      const pageKey = String(s.metadata?.pageKey || "").trim();
      const isBoost = s.metadata?.kind === "boost";
      let provisioned = true;
      if (isBoost) {
        // Per-page Boost — pin the listing to #1 on that page (don't touch Tier).
        if (slug && describePageKey(pageKey)) {
          await activateBoost(slug, pageKey, Date.now() + BOOST_TTL_MS);
        }
      } else if (slug) {
        provisioned = await setTier(slug, "Featured", true);
        if (!provisioned) {
          console.error(
            `[oohsource] PAID BUT NOT PROVISIONED: slug "${slug}" not found in Airtable — needs manual Tier=Featured`
          );
        }
      }
      // Heads-up email on the sale (best-effort; never fail the webhook).
      if (slug) {
        try {
          await sendPaymentAdminAlert({
            slug,
            kind:
              (isBoost
                ? `Boost${pageKey ? ` — ${describePageKey(pageKey) || pageKey}` : ""}`
                : "Featured") +
              (provisioned ? "" : " ⚠ NOT AUTO-PROVISIONED — set tier manually"),
            amountCents: s.amount_total,
            currency: s.currency,
            email: s.customer_details?.email || s.customer_email || null,
          });
        } catch (e) {
          console.error("[oohsource] payment alert failed:", e);
        }
      }
    } else if (event.type === "invoice.payment_succeeded") {
      // Renewal: re-extend an active boost's window so it never lapses while paid.
      const inv = event.data.object as Stripe.Invoice & {
        subscription_details?: { metadata?: Record<string, string> };
      };
      const meta = inv.subscription_details?.metadata || {};
      if (meta.kind === "boost") {
        const slug = String(meta.slug || "").trim();
        const pageKey = String(meta.pageKey || "").trim();
        if (slug && describePageKey(pageKey)) {
          await activateBoost(slug, pageKey, Date.now() + BOOST_TTL_MS);
        }
      }
    } else if (event.type === "customer.subscription.deleted") {
      const sub = event.data.object as Stripe.Subscription;
      const slug = String(sub.metadata?.slug || "").trim();
      const pageKey = String(sub.metadata?.pageKey || "").trim();
      if (sub.metadata?.kind === "boost") {
        if (slug && pageKey) await deactivateBoost(slug, pageKey);
      } else if (slug) {
        await setTier(slug, "Free");
      }
    }
  } catch (e) {
    console.error("[oohsource] stripe webhook handler error:", e);
    // 200 so Stripe doesn't retry forever on an Airtable hiccup; logged above.
    return NextResponse.json({ received: true, handlerError: true });
  }

  return NextResponse.json({ received: true });
}
