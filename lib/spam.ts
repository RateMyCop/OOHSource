// Conservative "obvious spam" heuristics for directory submissions.
// ONLY near-zero-false-positive signals: throwaway/disposable submitter email
// domains, and known web-dev agency demo/template hosts (a submission whose
// "website" lives there isn't a real company site). Anything subtler — a
// gmail/company-name mismatch, a display-hardware OEM, an off-topic business —
// is deliberately NOT auto-rejected; those stay in the queue for human review.
// Add a domain/host here only when it's unambiguously spam.

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  // seen in actual OOHsource spam submissions
  "emailsl.com",
  "tillisweb.com",
  "brainer.one",
  // well-known disposable / temp-mail providers
  "mailinator.com",
  "guerrillamail.com",
  "guerrillamail.net",
  "guerrillamailblock.com",
  "sharklasers.com",
  "grr.la",
  "10minutemail.com",
  "yopmail.com",
  "trashmail.com",
  "getnada.com",
  "dispostable.com",
  "maildrop.cc",
  "throwawaymail.com",
  "temp-mail.org",
  "tempmail.com",
  "mailnesia.com",
  "fakeinbox.com",
  "mohmal.com",
  "moakt.com",
  "spam4.me",
]);

// Hostnames (or parent domains) of web-dev agencies' demo/template sites.
const SPAM_WEBSITE_HOSTS = ["projectblaze.co.in"];

function emailDomain(email: string): string {
  return (email || "").toLowerCase().trim().split("@")[1] || "";
}

function websiteHost(url: string): string {
  return (url || "")
    .toLowerCase()
    .trim()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0];
}

export function isObviousSpam(input: {
  email?: string;
  website?: string;
}): { spam: boolean; reason: string } {
  const dom = emailDomain(input.email || "");
  if (dom && DISPOSABLE_EMAIL_DOMAINS.has(dom)) {
    return { spam: true, reason: `disposable email domain (${dom})` };
  }
  const host = websiteHost(input.website || "");
  if (host && SPAM_WEBSITE_HOSTS.some((h) => host === h || host.endsWith("." + h))) {
    return { spam: true, reason: `dev/template host (${host})` };
  }
  return { spam: false, reason: "" };
}
