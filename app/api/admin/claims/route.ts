import { NextResponse } from "next/server";
import {
  fetchClaims,
  deleteAirtableRecords,
  updateAirtableRecord,
} from "@/lib/airtable";

export const dynamic = "force-dynamic";

const CLAIMS_TABLE = process.env.AIRTABLE_CLAIMS_TABLE || "Claims";

// Admin-key GET: recent listing claims (company, email, status, domain match,
// created time). Used to see who has claimed / verified their listing.
export async function GET(req: Request) {
  const key = (req.headers.get("x-admin-key") || "").trim();
  const configured = (process.env.ADMIN_KEY || "").trim();
  if (!configured || key !== configured) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  try {
    const claims = await fetchClaims(200);
    return NextResponse.json({ ok: true, count: claims.length, claims });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: (e as Error).message },
      { status: 500 }
    );
  }
}

// Admin-key POST: remove a claim. Body: { id | ids, action? } where action is
// "delete" (default — hard-remove the row, for spam/bogus/test claims) or
// "reject" (Status="Rejected", kept for audit; still grants no access since the
// owner-auth rule only honors Approved/Verified or confirmed+domain-match).
export async function POST(req: Request) {
  const key = (req.headers.get("x-admin-key") || "").trim();
  const configured = (process.env.ADMIN_KEY || "").trim();
  if (!configured || key !== configured) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  let body: { id?: string; ids?: string[]; action?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid json" }, { status: 400 });
  }
  const ids = (Array.isArray(body.ids) ? body.ids : body.id ? [body.id] : [])
    .map((s) => String(s).trim())
    .filter(Boolean);
  const action = String(body.action ?? "delete").trim().toLowerCase();
  if (ids.length === 0) {
    return NextResponse.json({ ok: false, error: "id or ids required" }, { status: 400 });
  }
  if (action !== "delete" && action !== "reject") {
    return NextResponse.json(
      { ok: false, error: "action must be 'delete' or 'reject'" },
      { status: 400 }
    );
  }
  try {
    if (action === "reject") {
      for (const id of ids) {
        await updateAirtableRecord(id, { Status: "Rejected" }, CLAIMS_TABLE);
      }
      return NextResponse.json({ ok: true, rejected: ids });
    }
    const deleted = await deleteAirtableRecords(ids, CLAIMS_TABLE);
    return NextResponse.json({ ok: true, deleted, ids });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: (e as Error).message },
      { status: 500 }
    );
  }
}
