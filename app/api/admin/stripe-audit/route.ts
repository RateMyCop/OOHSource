import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// Cross-check every PAID Stripe checkout against Airtable: for each completed
// Featured purchase, confirm the vendor's Tier is actually "Featured" (and that
// the slug resolves at all). Surfaces paid-but-unprovisioned customers — the
// class of bug where setTier silently no-op'd. Read-only. Auth: x-admin-key.
export async function GET(req: Request) {
  const key = (req.headers.get("x-admin-key") || "").trim();
  if (!process.env.ADMIN_KEY || key !== process.env.ADMIN_KEY.trim()) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const sk = process.env.STRIPE_SECRET_KEY || "";
  const at = process.env.AIRTABLE_TOKEN || "";
  const base = process.env.AIRTABLE_BASE_ID || "";
  const table = process.env.AIRTABLE_TABLE_NAME || "Vendors";
  if (!sk || !at || !base) {
    return NextResponse.json({ ok: false, error: "not configured" }, { status: 503 });
  }

  try {
    // 1) All checkout sessions (paginate Stripe's 100-per-page list).
    const sessions: StripeSession[] = [];
    let startingAfter: string | null = null;
    do {
      const q = new URLSearchParams({ limit: "100" });
      if (startingAfter) q.set("starting_after", startingAfter);
      const res = await fetch(
        "https://api.stripe.com/v1/checkout/sessions?" + q.toString(),
        { headers: { Authorization: `Bearer ${sk}` }, cache: "no-store" }
      );
      if (!res.ok) {
        return NextResponse.json(
          { ok: false, error: `Stripe ${res.status}: ${(await res.text()).slice(0, 200)}` },
          { status: 502 }
        );
      }
      const page = (await res.json()) as { data: StripeSession[]; has_more: boolean };
      sessions.push(...page.data);
      startingAfter = page.has_more ? page.data[page.data.length - 1].id : null;
    } while (startingAfter);

    // 2) Airtable Slug -> {tier, name, status}
    const vmap: Record<string, { tier: string; name: string; status: string }> = {};
    let offset: string | undefined;
    do {
      const url = new URL(
        `https://api.airtable.com/v0/${base}/${encodeURIComponent(table)}`
      );
      url.searchParams.set("pageSize", "100");
      ["Slug", "Tier", "Name", "Status"].forEach((f) =>
        url.searchParams.append("fields[]", f)
      );
      if (offset) url.searchParams.set("offset", offset);
      const res = await fetch(url.toString(), {
        headers: { Authorization: `Bearer ${at}` },
        cache: "no-store",
      });
      if (!res.ok) {
        return NextResponse.json(
          { ok: false, error: `Airtable ${res.status}: ${(await res.text()).slice(0, 200)}` },
          { status: 502 }
        );
      }
      const data = (await res.json()) as {
        records?: { fields?: { Slug?: string; Tier?: string; Name?: string; Status?: string } }[];
        offset?: string;
      };
      for (const r of data.records ?? []) {
        const slug = (r.fields?.Slug || "").trim();
        if (slug)
          vmap[slug] = {
            tier: r.fields?.Tier || "Free",
            name: r.fields?.Name || "",
            status: r.fields?.Status || "",
          };
      }
      offset = data.offset;
    } while (offset);

    // 3) Analyze paid sessions.
    const paid = sessions.filter(
      (s) => s.payment_status === "paid" || s.status === "complete"
    );
    const rows = paid.map((s) => {
      const slug = (s.client_reference_id || s.metadata?.slug || "").trim();
      const isBoost = s.metadata?.kind === "boost";
      const v = vmap[slug];
      return {
        slug: slug || "(none)",
        kind: isBoost ? "Boost" : "Featured",
        amount: (s.amount_total || 0) / 100,
        currency: (s.currency || "").toUpperCase(),
        email: s.customer_details?.email || s.customer_email || "",
        date: new Date((s.created || 0) * 1000).toISOString().slice(0, 10),
        inAirtable: !!v,
        airtableTier: v ? v.tier : null,
        airtableName: v ? v.name : null,
        airtableStatus: v ? v.status : null,
      };
    });

    const problems = rows.filter(
      (r) => r.kind === "Featured" && r.airtableTier !== "Featured"
    );

    return NextResponse.json({
      ok: true,
      totals: {
        sessions: sessions.length,
        paid: paid.length,
        featuredPaid: rows.filter((r) => r.kind === "Featured").length,
        boostPaid: rows.filter((r) => r.kind === "Boost").length,
        vendors: Object.keys(vmap).length,
        problems: problems.length,
      },
      problems,
      allPaid: rows.sort((a, b) => a.date.localeCompare(b.date)),
    });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: (e as Error).message },
      { status: 500 }
    );
  }
}

type StripeSession = {
  id: string;
  created?: number;
  status?: string;
  payment_status?: string;
  amount_total?: number | null;
  currency?: string | null;
  client_reference_id?: string | null;
  customer_email?: string | null;
  customer_details?: { email?: string | null } | null;
  metadata?: { slug?: string; kind?: string; pageKey?: string } | null;
};
