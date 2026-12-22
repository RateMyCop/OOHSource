import { NextResponse } from "next/server";
import { fetchClaims } from "@/lib/airtable";
import { emailConfigured, sendStuckClaimsAlert } from "@/lib/email";
import { kv } from "@/lib/kv";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Monitor the claims queue for listings that are STUCK — a claim was filed but
// landed in a state that will never auto-grant owner access, so it needs a
// human to Approve (a legit owner) or clear it. Access auto-grants only when a
// claim is Approved/Verified, or "Email confirmed" AND the email domain matches
// the company site; everything else below is stuck.
//
// Stuck = one of:
//   - "Needs review"      (create/email fallback)
//   - "Email confirmed" + domain mismatch   (generic inbox — needs manual Approve)
//   - "Pending email" older than STALE_DAYS  (verification never completed)
//
// Only NEWLY stuck claims are emailed: alerted ids are tracked in KV so the
// team hears about each stuck claim once, not every run. Ids that are no longer
// stuck (resolved) are pruned, so a claim that becomes stuck again re-alerts.
// Auth: Bearer CRON_SECRET (Vercel sends this) OR x-admin-key.

const STALE_DAYS = 2;
const KV_KEY = "oohs:stuck-claims:alerted";

type StuckRow = {
  id: string;
  company: string;
  email: string;
  slug: string;
  status: string;
  reason: string;
  ageDays: number;
};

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
    const claims = await fetchClaims(200);
    const now = Date.now();
    const ageDays = (iso: string) => {
      const t = Date.parse(iso);
      return Number.isFinite(t) ? Math.floor((now - t) / 86400000) : 0;
    };

    const stuck: StuckRow[] = [];
    for (const c of claims) {
      const s = c.status.toLowerCase();
      if (s === "approved" || s === "verified") continue; // has access
      if (s === "email confirmed" && c.domainMatch) continue; // has access
      const age = ageDays(c.created);
      let reason: string | null = null;
      if (s === "needs review") reason = "needs review (submission fallback)";
      else if (s === "email confirmed" && !c.domainMatch)
        reason = "confirmed on a non-matching inbox — needs manual approval";
      else if (s === "pending email" && age >= STALE_DAYS)
        reason = `verification never completed (${age}d) — email may be spam-filtered`;
      if (!reason) continue; // fresh "Pending email" within grace — leave it
      stuck.push({
        id: c.id,
        company: c.company,
        email: c.email,
        slug: c.slug,
        status: c.status,
        reason,
        ageDays: age,
      });
    }

    const stuckIds = stuck.map((r) => r.id);
    const store = kv();

    // Which stuck claims are new since we last alerted?
    let prevAlerted: string[] = [];
    if (store) {
      try {
        prevAlerted = ((await store.smembers(KV_KEY)) as string[]) || [];
      } catch {
        prevAlerted = [];
      }
    }
    const prevSet = new Set(prevAlerted);
    const newStuck = stuck.filter((r) => !prevSet.has(r.id));
    const resolvedIds = prevAlerted.filter((id) => !stuckIds.includes(id));

    let emailed = false;
    if (!dry && newStuck.length && emailConfigured()) {
      await sendStuckClaimsAlert(newStuck);
      emailed = true;
    }

    // Update the alerted set: add new stuck ids, drop resolved ones.
    if (!dry && store) {
      try {
        const add = newStuck.map((r) => r.id);
        if (add.length) await store.sadd(KV_KEY, add[0], ...add.slice(1));
        if (resolvedIds.length)
          await store.srem(KV_KEY, resolvedIds[0], ...resolvedIds.slice(1));
      } catch {
        /* non-fatal */
      }
    }

    return NextResponse.json({
      ok: true,
      dry,
      stuck: stuck.length,
      newStuck: newStuck.length,
      resolved: resolvedIds.length,
      emailed,
      kv: Boolean(store),
      rows: stuck,
    });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: String(e).slice(0, 300) },
      { status: 500 }
    );
  }
}
