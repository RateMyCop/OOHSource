import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// Identify which Stripe account the OOHsource server's live key belongs to — so
// we can find which account/login holds the Featured payments without guessing.
// Calls GET /v1/account with the server's own key (nothing secret is returned,
// only the account's id/email/name). Auth: x-admin-key.
export async function GET(req: Request) {
  const key = (req.headers.get("x-admin-key") || "").trim();
  if (!process.env.ADMIN_KEY || key !== process.env.ADMIN_KEY.trim()) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const sk = process.env.STRIPE_SECRET_KEY || "";
  if (!sk) {
    return NextResponse.json({ ok: false, error: "stripe not configured" }, { status: 503 });
  }
  try {
    const res = await fetch("https://api.stripe.com/v1/account", {
      headers: { Authorization: `Bearer ${sk}` },
      cache: "no-store",
    });
    if (!res.ok) {
      return NextResponse.json(
        { ok: false, error: `Stripe ${res.status}: ${(await res.text()).slice(0, 200)}` },
        { status: 502 }
      );
    }
    const a = (await res.json()) as {
      id?: string;
      email?: string | null;
      business_profile?: { name?: string | null; support_email?: string | null } | null;
      settings?: { dashboard?: { display_name?: string | null } | null } | null;
      country?: string | null;
    };
    return NextResponse.json({
      ok: true,
      id: a.id ?? null,
      email: a.email ?? null,
      support_email: a.business_profile?.support_email ?? null,
      business_name: a.business_profile?.name ?? null,
      display_name: a.settings?.dashboard?.display_name ?? null,
      country: a.country ?? null,
    });
  } catch (e) {
    return NextResponse.json({ ok: false, error: String(e).slice(0, 300) }, { status: 500 });
  }
}
