import { NextResponse } from "next/server";
import { fetchPendingVendors, rejectVendor } from "@/lib/airtable";
import { isObviousSpam } from "@/lib/spam";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Daily backstop to the submit-time spam gate (lib/spam.ts): sweeps the review
// queue and rejects any submission that matches the obvious-spam heuristics —
// catches anything already queued and anything from a domain/host added to the
// denylist after it was submitted. Conservative by design; borderline items are
// left for human review.
// Auth: Bearer CRON_SECRET (Vercel) OR x-admin-key. ?dry=1 reports without rejecting.
export async function GET(req: Request) {
  const key = (req.headers.get("x-admin-key") || "").trim();
  const auth = (req.headers.get("authorization") || "").trim();
  const okAdmin = process.env.ADMIN_KEY && key === process.env.ADMIN_KEY.trim();
  const okCron =
    process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET.trim()}`;
  if (!okAdmin && !okCron) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const dry = new URL(req.url).searchParams.get("dry") === "1";

  try {
    const rows = await fetchPendingVendors(100);
    const matched: { name: string; submitter: string; reason: string }[] = [];
    for (const r of rows) {
      const v = isObviousSpam({ email: r.submitter, website: r.website });
      if (!v.spam) continue;
      if (!dry) await rejectVendor(r.id);
      matched.push({ name: r.name, submitter: r.submitter, reason: v.reason });
    }
    return NextResponse.json({
      ok: true,
      scanned: rows.length,
      rejected: dry ? 0 : matched.length,
      dry,
      matched,
    });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: String(e).slice(0, 300) },
      { status: 500 }
    );
  }
}
