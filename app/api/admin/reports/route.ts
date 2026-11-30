import { NextResponse } from "next/server";
import { fetchReports } from "@/lib/airtable";

export const dynamic = "force-dynamic";

// Read-only view of the listing "Reports" table (issue reports / suggested
// edits submitted from a listing page's report form), so they can be inspected
// without the owner-login admin UI. Optional ?q= filters by vendor/slug/details/
// reporter. Auth: x-admin-key.
export async function GET(req: Request) {
  const key = (req.headers.get("x-admin-key") || "").trim();
  if (!process.env.ADMIN_KEY || key !== process.env.ADMIN_KEY.trim()) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const q = (new URL(req.url).searchParams.get("q") || "").trim().toLowerCase();
  try {
    let rows = await fetchReports(50);
    if (q) {
      rows = rows.filter(
        (r) =>
          r.vendor.toLowerCase().includes(q) ||
          r.slug.toLowerCase().includes(q) ||
          r.details.toLowerCase().includes(q) ||
          r.reporter.toLowerCase().includes(q)
      );
    }
    return NextResponse.json({ ok: true, count: rows.length, rows });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: String(e).slice(0, 300) },
      { status: 500 }
    );
  }
}
