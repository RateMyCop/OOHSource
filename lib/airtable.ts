import { Vendor, CategorySlug } from "./types";
import { CATEGORIES } from "./data";

const TOKEN = process.env.AIRTABLE_TOKEN;
const BASE_ID = process.env.AIRTABLE_BASE_ID;
const TABLE = process.env.AIRTABLE_TABLE_NAME || "Vendors";
const CLAIMS_TABLE = process.env.AIRTABLE_CLAIMS_TABLE || "Claims";

export function airtableConfigured(): boolean {
  return Boolean(TOKEN && BASE_ID);
}

// Map the human category name (stored in Airtable) back to our slug.
const NAME_TO_SLUG: Record<string, CategorySlug> = CATEGORIES.reduce(
  (acc, c) => {
    acc[c.name.toLowerCase()] = c.slug;
    return acc;
  },
  {} as Record<string, CategorySlug>
);

function slugify(s: string): string {
  return s
    .toLowerCase()
    .trim()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// Airtable multi-select fields come back as arrays; text fields as strings.
function numOrUndef(v: unknown): number | undefined {
  if (v === null || v === undefined || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

// Gallery accepts an Airtable attachment array ([{ url }]) or a delimited
// text field (URLs separated by newlines or commas).
function galleryFrom(field: unknown): string[] {
  if (Array.isArray(field)) {
    return field
      .map((x) =>
        typeof x === "string"
          ? x
          : typeof (x as { url?: unknown })?.url === "string"
          ? (x as { url: string }).url
          : ""
      )
      .filter(Boolean);
  }
  return String(field ?? "")
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter((u) => /^https?:\/\//i.test(u));
}

function toArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  if (typeof v === "string") {
    const s = v.trim();
    if (!s) return [];
    // Some rows store the value as a JSON-array string, e.g.
    // ["Place-based","Digital / DOOH"] — parse it so the brackets/quotes don't
    // leak into the UI. Fall back to a delimiter split otherwise.
    if (s.startsWith("[") && s.endsWith("]")) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed))
          return parsed.map((x) => String(x).trim()).filter(Boolean);
      } catch {
        /* not valid JSON — fall through and clean stray characters */
      }
    }
    return s
      .split(",")
      // Strip any stray brackets/quotes left by a JSON-ish string.
      .map((x) => x.replace(/^[\s["']+|[\s\]"']+$/g, "").trim())
      .filter(Boolean);
  }
  return [];
}

// Public wrapper so other modules (e.g. the admin write path) can convert a
// set of Airtable field values into the Vendor shape the snapshot stores,
// without re-reading Airtable.
export function vendorFromFields(fields: Record<string, unknown>): Vendor | null {
  return mapRecord(fields);
}

function mapRecord(fields: Record<string, unknown>): Vendor | null {
  const name = (fields.Name ?? fields.name) as string | undefined;
  if (!name) return null;

  const categoryName = String(fields.Category ?? "");
  const categorySlug =
    NAME_TO_SLUG[categoryName.toLowerCase()] ??
    (slugify(categoryName) as CategorySlug);

  const slugField = fields.Slug ? String(fields.Slug).trim() : "";
  const slug = slugField || slugify(String(name));

  // Logo: accept a URL string, or an Airtable attachment array ([{ url }]).
  let logo = "";
  const logoField = fields.Logo;
  if (typeof logoField === "string") {
    logo = logoField.trim();
  } else if (Array.isArray(logoField) && logoField.length > 0) {
    const first = logoField[0] as { url?: unknown };
    if (typeof first?.url === "string") logo = first.url;
  }

  // Only two tiers now: Featured (paid) and Free. Any legacy value (e.g.
  // "Premium") collapses to Free.
  const tierRaw = String(fields.Tier ?? "Free");
  const tier = (tierRaw === "Featured" ? "Featured" : "Free") as Vendor["tier"];

  return {
    slug,
    name: String(name),
    categorySlug,
    subcategory: String(fields.Subcategory ?? ""),
    formats: toArray(fields.Formats),
    location: String(fields.Location ?? ""),
    coverage: String(fields.Coverage ?? ""),
    website: String(fields.Website ?? ""),
    logo,
    heroImage: String(fields["Hero Image"] ?? ""),
    gallery: galleryFrom(fields.Gallery),
    x: String(fields.X ?? ""),
    facebook: String(fields.Facebook ?? ""),
    instagram: String(fields.Instagram ?? ""),
    youtube: String(fields.YouTube ?? ""),
    linkedin: String(fields.LinkedIn ?? ""),
    contactEmail: String(fields["Contact Email"] ?? ""),
    googleRating: numOrUndef(fields["Google Rating"]),
    googleReviews: numOrUndef(fields["Google Reviews"]),
    yelpRating: numOrUndef(fields["Yelp Rating"]),
    yelpReviews: numOrUndef(fields["Yelp Reviews"]),
    facebookRating: numOrUndef(fields["Facebook Rating"]),
    facebookReviews: numOrUndef(fields["Facebook Reviews"]),
    phone: String(fields.Phone ?? ""),
    address: String(fields.Address ?? ""),
    marketsServed: toArray(fields["Markets Served"]),
    description: String(fields.Description ?? ""),
    specialties: toArray(fields.Specialties),
    tier,
    verified: Boolean(fields.Verified),
  };
}

interface AirtableRecord {
  fields?: Record<string, unknown>;
}

// One full paginated pass over the Vendors table. `fresh` bypasses Next's fetch
// cache (no-store) so a retry gets valid offset tokens; the cached path is used
// otherwise (and always during the build, where no-store isn't allowed).
async function fetchVendorPages(fresh: boolean): Promise<Vendor[]> {
  const base = `https://api.airtable.com/v0/${BASE_ID}/${encodeURIComponent(
    TABLE
  )}`;
  const out: Vendor[] = [];
  let offset: string | undefined;

  do {
    const url = new URL(base);
    url.searchParams.set("pageSize", "100");
    if (offset) url.searchParams.set("offset", offset);

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${TOKEN}` },
      ...(fresh
        ? { cache: "no-store" as const }
        : { next: { revalidate: 60 } }),
    });

    if (!res.ok) {
      throw new Error(`Airtable responded ${res.status}: ${await res.text()}`);
    }

    const data = (await res.json()) as {
      records?: AirtableRecord[];
      offset?: string;
    };

    for (const rec of data.records ?? []) {
      const f = rec.fields ?? {};
      // Moderation gate: hide any record whose Status is set to something other
      // than "Published". New submissions land as "Pending Review" (hidden);
      // existing rows with no Status stay visible.
      const status = String(f.Status ?? "").trim().toLowerCase();
      if (status && status !== "published") {
        continue;
      }
      const v = mapRecord(f);
      if (v) out.push(v);
    }

    offset = data.offset;
  } while (offset);

  return out;
}

// Airtable pagination offset tokens are short-lived: if the list changes (e.g.
// a record is created) or the fleet is slow between pages, a later page 422s
// with LIST_RECORDS_ITERATOR_NOT_AVAILABLE. Rate-limit (429) and 5xx blips are
// similar. On any of these, restart the whole pagination from scratch — using a
// fresh (uncached) read so the new offset chain is valid — up to a few times.
export async function fetchAirtableVendors(): Promise<Vendor[]> {
  const isBuild = process.env.NEXT_PHASE === "phase-production-build";
  const MAX_ATTEMPTS = 3;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      // First pass uses the cached path (build-safe, deduped across pages);
      // retries read fresh to get valid offsets — but never during the build.
      return await fetchVendorPages(attempt > 1 && !isBuild);
    } catch (err) {
      lastErr = err;
      const retryable =
        /LIST_RECORDS_ITERATOR_NOT_AVAILABLE|responded 429|responded 50\d/i.test(
          String(err)
        );
      if (!retryable || attempt === MAX_ATTEMPTS) throw err;
      console.error(
        `[oohsource] Airtable list retry ${attempt}/${MAX_ATTEMPTS}:`,
        String(err).slice(0, 160)
      );
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
  throw lastErr;
}

// Fetch a map of Slug -> record id for all Vendors (only the Slug field).
export async function fetchVendorIdMap(): Promise<Record<string, string>> {
  if (!TOKEN || !BASE_ID) throw new Error("Airtable is not configured");
  const base = `https://api.airtable.com/v0/${BASE_ID}/${encodeURIComponent(
    TABLE
  )}`;
  const map: Record<string, string> = {};
  let offset: string | undefined;
  do {
    const url = new URL(base);
    url.searchParams.set("pageSize", "100");
    url.searchParams.set("fields[]", "Slug");
    if (offset) url.searchParams.set("offset", offset);
    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${TOKEN}` },
      cache: "no-store",
    });
    if (!res.ok) {
      throw new Error(`Airtable list failed ${res.status}: ${await res.text()}`);
    }
    const data = (await res.json()) as {
      records?: { id: string; fields?: { Slug?: string } }[];
      offset?: string;
    };
    for (const r of data.records ?? []) {
      const slug = r.fields?.Slug ? String(r.fields.Slug).trim() : "";
      if (slug && r.id) map[slug] = r.id;
    }
    offset = data.offset;
  } while (offset);
  return map;
}

// Find a single Vendor record id by its Slug (targeted, unlike fetchVendorIdMap
// which pulls every row). Returns null if not found.
export async function findVendorRecordIdBySlug(
  slug: string
): Promise<string | null> {
  if (!TOKEN || !BASE_ID) return null;
  const safe = slug.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const url = new URL(
    `https://api.airtable.com/v0/${BASE_ID}/${encodeURIComponent(TABLE)}`
  );
  url.searchParams.set("filterByFormula", `{Slug}='${safe}'`);
  url.searchParams.set("maxRecords", "1");
  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${TOKEN}` },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Airtable slug lookup failed ${res.status}: ${await res.text()}`);
  }
  const data = (await res.json()) as { records?: { id?: string }[] };
  return data.records?.[0]?.id ?? null;
}

// Batch create records (Airtable allows 10 per POST request).
export async function createAirtableRecords(
  recordsFields: Record<string, unknown>[],
  tableName: string = TABLE
): Promise<number> {
  if (!TOKEN || !BASE_ID) throw new Error("Airtable is not configured");
  const url = `https://api.airtable.com/v0/${BASE_ID}/${encodeURIComponent(
    tableName
  )}`;
  let created = 0;
  for (let i = 0; i < recordsFields.length; i += 10) {
    const chunk = recordsFields.slice(i, i + 10).map((fields) => ({ fields }));
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ records: chunk, typecast: true }),
      cache: "no-store",
    });
    if (!res.ok) {
      throw new Error(
        `Airtable batch create failed ${res.status}: ${await res.text()}`
      );
    }
    created += chunk.length;
  }
  return created;
}

// Batch update records (Airtable allows 10 per PATCH request).
export async function updateAirtableRecords(
  records: { id: string; fields: Record<string, unknown> }[],
  tableName: string = TABLE
): Promise<void> {
  if (!TOKEN || !BASE_ID) throw new Error("Airtable is not configured");
  const url = `https://api.airtable.com/v0/${BASE_ID}/${encodeURIComponent(
    tableName
  )}`;
  for (let i = 0; i < records.length; i += 10) {
    const chunk = records.slice(i, i + 10);
    const res = await fetch(url, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ records: chunk, typecast: true }),
      cache: "no-store",
    });
    if (!res.ok) {
      throw new Error(
        `Airtable batch update failed ${res.status}: ${await res.text()}`
      );
    }
  }
}

// Batch delete records by id (Airtable allows 10 per DELETE request).
export async function deleteAirtableRecords(
  ids: string[],
  tableName: string = TABLE
): Promise<number> {
  if (!TOKEN || !BASE_ID) throw new Error("Airtable is not configured");
  let deleted = 0;
  for (let i = 0; i < ids.length; i += 10) {
    const chunk = ids.slice(i, i + 10);
    const url = new URL(
      `https://api.airtable.com/v0/${BASE_ID}/${encodeURIComponent(tableName)}`
    );
    for (const id of chunk) url.searchParams.append("records[]", id);
    const res = await fetch(url.toString(), {
      method: "DELETE",
      headers: { Authorization: `Bearer ${TOKEN}` },
      cache: "no-store",
    });
    if (!res.ok) {
      throw new Error(
        `Airtable batch delete failed ${res.status}: ${await res.text()}`
      );
    }
    deleted += chunk.length;
  }
  return deleted;
}

// Create a single record. Defaults to the Vendors table; pass a tableName to
// write elsewhere (e.g. "Reports"). Uses typecast so string values can be
// written to single/multi-select fields (Airtable creates options as needed).
export async function createAirtableRecord(
  fields: Record<string, unknown>,
  tableName: string = TABLE
): Promise<string> {
  if (!TOKEN || !BASE_ID) throw new Error("Airtable is not configured");
  const url = `https://api.airtable.com/v0/${BASE_ID}/${encodeURIComponent(
    tableName
  )}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ records: [{ fields }], typecast: true }),
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(
      `Airtable create failed ${res.status}: ${await res.text()}`
    );
  }
  const data = (await res.json()) as { records?: { id?: string }[] };
  return data.records?.[0]?.id ?? "";
}

export type ClaimRow = {
  slug: string;
  company: string;
  status: string;
  domainMatch: boolean;
};

// All claims filed by a given email (case-insensitive). Used to decide which
// listings a signed-in owner may manage.
export async function fetchClaimsByEmail(email: string): Promise<ClaimRow[]> {
  if (!TOKEN || !BASE_ID) return [];
  const safe = email.toLowerCase().replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const url = new URL(
    `https://api.airtable.com/v0/${BASE_ID}/${encodeURIComponent(CLAIMS_TABLE)}`
  );
  url.searchParams.set("filterByFormula", `LOWER({Claimant Email})='${safe}'`);
  url.searchParams.set("maxRecords", "50");
  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${TOKEN}` },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Airtable claims query failed ${res.status}: ${await res.text()}`);
  }
  const data = (await res.json()) as {
    records?: { fields?: Record<string, unknown> }[];
  };
  return (data.records ?? [])
    .map((r) => {
      const f = r.fields ?? {};
      return {
        slug: String(f["Vendor Slug"] ?? "").trim(),
        company: String(f.Company ?? "").trim(),
        status: String(f.Status ?? "").trim(),
        domainMatch:
          String(f["Domain Match"] ?? "").trim().toLowerCase() === "yes",
      };
    })
    .filter((c) => c.slug);
}

const REPORTS_TABLE = process.env.AIRTABLE_REPORTS_TABLE || "Reports";

export type ClaimFull = {
  id: string;
  company: string;
  slug: string;
  email: string;
  status: string;
  domainMatch: boolean;
  note: string;
  created: string;
};

// All claims (most recent first), with record ids so admin can approve them.
// `revalidate` (seconds) opts into Next's fetch cache instead of no-store, so a
// statically-generated/ISR page (the homepage's "Recently Added") can read
// claims without forcing itself dynamic. Admin callers omit it and get fresh
// data (no-store).
export async function fetchClaims(
  max = 100,
  opts?: { revalidate?: number }
): Promise<ClaimFull[]> {
  if (!TOKEN || !BASE_ID) return [];
  const url = new URL(
    `https://api.airtable.com/v0/${BASE_ID}/${encodeURIComponent(CLAIMS_TABLE)}`
  );
  url.searchParams.set("pageSize", String(Math.min(max, 100)));
  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${TOKEN}` },
    ...(typeof opts?.revalidate === "number"
      ? { next: { revalidate: opts.revalidate } }
      : { cache: "no-store" as const }),
  });
  if (!res.ok) {
    throw new Error(`Airtable claims list failed ${res.status}: ${await res.text()}`);
  }
  const data = (await res.json()) as {
    records?: { id: string; createdTime?: string; fields?: Record<string, unknown> }[];
  };
  return (data.records ?? [])
    .map((rec) => {
      const f = rec.fields ?? {};
      return {
        id: rec.id,
        company: String(f.Company ?? "").trim(),
        slug: String(f["Vendor Slug"] ?? "").trim(),
        email: String(f["Claimant Email"] ?? "").trim(),
        status: String(f.Status ?? "").trim(),
        domainMatch: String(f["Domain Match"] ?? "").trim().toLowerCase() === "yes",
        note: String(f.Note ?? "").trim(),
        created: rec.createdTime || "",
      };
    })
    .sort((a, b) => b.created.localeCompare(a.created));
}

export async function approveClaim(id: string): Promise<void> {
  await updateAirtableRecord(id, { Status: "Approved" }, CLAIMS_TABLE);
}

export type PendingVendor = {
  id: string;
  name: string;
  slug: string;
  website: string;
  category: string;
  submitter: string;
  status: string;
  created: string;
};

// Vendor submissions awaiting review (any Status set and not "Published").
export async function fetchPendingVendors(max = 100): Promise<PendingVendor[]> {
  if (!TOKEN || !BASE_ID) return [];
  const url = new URL(
    `https://api.airtable.com/v0/${BASE_ID}/${encodeURIComponent(TABLE)}`
  );
  url.searchParams.set("pageSize", String(Math.min(max, 100)));
  url.searchParams.set(
    "filterByFormula",
    `AND(NOT({Status}=''), NOT({Status}='Published'), NOT({Status}='Rejected'))`
  );
  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${TOKEN}` },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Airtable pending list failed ${res.status}: ${await res.text()}`);
  }
  const data = (await res.json()) as {
    records?: { id: string; createdTime?: string; fields?: Record<string, unknown> }[];
  };
  return (data.records ?? [])
    .map((rec) => {
      const f = rec.fields ?? {};
      return {
        id: rec.id,
        name: String(f.Name ?? "").trim(),
        slug: String(f.Slug ?? "").trim(),
        website: String(f.Website ?? "").trim(),
        category: String(f.Category ?? "").trim(),
        submitter: String(f["Submitter Email"] ?? "").trim(),
        status: String(f.Status ?? "").trim(),
        created: rec.createdTime || "",
      };
    })
    .sort((a, b) => b.created.localeCompare(a.created));
}

// Publish a submission (Status="Published"). Optional `fields` lets the caller
// correct the record in the same write — e.g. fix a colliding Slug or set the
// right Category — which is safer than a slug-keyed patch when the submission's
// slug collides with an existing live listing.
export async function publishVendor(
  id: string,
  fields?: Record<string, unknown>
): Promise<void> {
  await updateAirtableRecord(id, { ...(fields || {}), Status: "Published" }, TABLE);
}

// Reject a submission (spam/off-topic/unwanted). "Rejected" is excluded from the
// review queue (fetchPendingVendors) and from the live snapshot, so it leaves the
// queue without being deleted (kept for audit).
export async function rejectVendor(id: string): Promise<void> {
  await updateAirtableRecord(id, { Status: "Rejected" }, TABLE);
}

export type ReportRow = {
  id: string;
  vendor: string;
  slug: string;
  type: string;
  details: string;
  reporter: string;
  status: string;
  created: string;
};

// Reported issues / suggested changes people submit on listings.
export async function fetchReports(max = 50): Promise<ReportRow[]> {
  if (!TOKEN || !BASE_ID) return [];
  const url = new URL(
    `https://api.airtable.com/v0/${BASE_ID}/${encodeURIComponent(REPORTS_TABLE)}`
  );
  url.searchParams.set("pageSize", String(Math.min(max, 100)));
  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${TOKEN}` },
    cache: "no-store",
  });
  if (!res.ok) return []; // table may not exist yet — non-fatal
  const data = (await res.json()) as {
    records?: { id: string; createdTime?: string; fields?: Record<string, unknown> }[];
  };
  return (data.records ?? [])
    .map((rec) => {
      const f = rec.fields ?? {};
      return {
        id: rec.id,
        vendor: String(f.Vendor ?? "").trim(),
        slug: String(f["Vendor Slug"] ?? "").trim(),
        type: String(f["Issue Type"] ?? "").trim(),
        details: String(f.Details ?? "").trim(),
        reporter: String(f["Reporter Email"] ?? "").trim(),
        status: String(f.Status ?? "").trim(),
        created: rec.createdTime || "",
      };
    })
    .sort((a, b) => b.created.localeCompare(a.created));
}

// Find a record ID by its Verify Token in the given table. Returns null if none.
export async function findRecordIdByToken(
  token: string,
  tableName: string = TABLE
): Promise<string | null> {
  if (!TOKEN || !BASE_ID) return null;
  const url = new URL(
    `https://api.airtable.com/v0/${BASE_ID}/${encodeURIComponent(tableName)}`
  );
  url.searchParams.set("filterByFormula", `{Verify Token}='${token}'`);
  url.searchParams.set("maxRecords", "1");
  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${TOKEN}` },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Airtable query failed ${res.status}: ${await res.text()}`);
  }
  const data = (await res.json()) as { records?: { id?: string }[] };
  return data.records?.[0]?.id ?? null;
}

// Look up a Claims record by its verify token, returning the fields the
// confirm flow needs to auto-verify the listing (which vendor, and whether the
// claimant's email domain matched the company's — our authorization bar).
export async function findClaimByToken(
  token: string
): Promise<{ id: string; slug: string; domainMatch: boolean; email: string } | null> {
  if (!TOKEN || !BASE_ID) return null;
  const url = new URL(
    `https://api.airtable.com/v0/${BASE_ID}/${encodeURIComponent(CLAIMS_TABLE)}`
  );
  url.searchParams.set("filterByFormula", `{Verify Token}='${token}'`);
  url.searchParams.set("maxRecords", "1");
  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${TOKEN}` },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Airtable query failed ${res.status}: ${await res.text()}`);
  }
  const data = (await res.json()) as {
    records?: { id?: string; fields?: Record<string, unknown> }[];
  };
  const rec = data.records?.[0];
  if (!rec?.id) return null;
  const f = rec.fields ?? {};
  return {
    id: rec.id,
    slug: String(f["Vendor Slug"] ?? "").trim(),
    domainMatch: String(f["Domain Match"] ?? "").trim().toLowerCase() === "yes",
    email: String(f["Claimant Email"] ?? "").trim(),
  };
}

// Update fields on a record by ID in the given table.
export async function updateAirtableRecord(
  recordId: string,
  fields: Record<string, unknown>,
  tableName: string = TABLE
): Promise<void> {
  if (!TOKEN || !BASE_ID) throw new Error("Airtable is not configured");
  const url = `https://api.airtable.com/v0/${BASE_ID}/${encodeURIComponent(
    tableName
  )}/${recordId}`;
  const res = await fetch(url, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ fields, typecast: true }),
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Airtable update failed ${res.status}: ${await res.text()}`);
  }
}

export interface UnverifiedRecord {
  id: string;
  createdTime: string;
  company: string;
  email: string;
  token: string;
}

// List every submission still awaiting email confirmation (Status =
// "Unverified"). Used by the resend endpoint and the stale-escalation cron.
// The set is small (only unconfirmed submissions), so callers filter in JS.
export async function fetchUnverifiedRecords(): Promise<UnverifiedRecord[]> {
  if (!TOKEN || !BASE_ID) throw new Error("Airtable is not configured");
  const baseUrl = `https://api.airtable.com/v0/${BASE_ID}/${encodeURIComponent(
    TABLE
  )}`;
  const out: UnverifiedRecord[] = [];
  let offset: string | undefined;
  do {
    const url = new URL(baseUrl);
    url.searchParams.set("pageSize", "100");
    url.searchParams.set("filterByFormula", "{Status}='Unverified'");
    if (offset) url.searchParams.set("offset", offset);
    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${TOKEN}` },
      cache: "no-store",
    });
    if (!res.ok) {
      throw new Error(
        `Airtable unverified list failed ${res.status}: ${await res.text()}`
      );
    }
    const data = (await res.json()) as {
      records?: {
        id: string;
        createdTime: string;
        fields?: Record<string, unknown>;
      }[];
      offset?: string;
    };
    for (const r of data.records ?? []) {
      const f = r.fields ?? {};
      out.push({
        id: r.id,
        createdTime: r.createdTime,
        company: String(f.Name ?? ""),
        email: String(f["Submitter Email"] ?? ""),
        token: String(f["Verify Token"] ?? ""),
      });
    }
    offset = data.offset;
  } while (offset);
  return out;
}
