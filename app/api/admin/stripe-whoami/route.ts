import { NextResponse } from "next/server";
import { stripe } from "@/lib/stripe";

export const dynamic = "force-dynamic";

// Identify which Stripe account the OOHsource server's live key belongs to —
// so we can tell which account/login holds the Featured payments without
// guessing. Reads the account via the server's own key (nothing secret is
// returned). Auth: x-admin-key.
export async function GET(req: Request) {
  const key = (req.headers.get("x-admin-key") || "").trim();
  if (!process.env.ADMIN_KEY || key !== process.env.ADMIN_KEY.trim()) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  if (!stripe) {
    return NextResponse.json({ ok: false, error: "stripe not configured" }, { status: 503 });
  }
  try {
    // No id => the account the API key belongs to (GET /v1/account).
    const acct = (await stripe.accounts.retrieve()) as {
      id?: string;
      email?: string | null;
      business_profile?: { name?: string | null; support_email?: string | null } | null;
      settings?: { dashboard?: { display_name?: string | null } | null } | null;
      country?: string | null;
    };
    return NextResponse.json({
      ok: true,
      id: acct.id,
      email: acct.email ?? null,
      support_email: acct.business_profile?.support_email ?? null,
      business_name: acct.business_profile?.name ?? null,
      display_name: acct.settings?.dashboard?.display_name ?? null,
      country: acct.country ?? null,
    });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: String(e).slice(0, 300) },
      { status: 500 }
    );
  }
}
