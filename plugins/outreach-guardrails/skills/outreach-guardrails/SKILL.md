---
name: outreach-guardrails
description: Build bulk SMS and email sending (marketing broadcasts, campaigns, newsletters, lead outreach, customer announcements) with the safeguards built in. Covers preview before send, an opt-out link in every message, one-click unsubscribe headers, a suppression list that survives contact deletion, frequency and daily caps, a re-check at send time, never sending the same message twice, and SMS page and cost limits. Use when the user wants to send bulk or marketing SMS/email, build a broadcast or campaign feature, add unsubscribe or opt-out, or review an existing bulk-messaging feature. Works with Termii, Twilio and Resend.
---

# Outreach guardrails

Bulk messaging fails in predictable ways. People keep getting messages after opting out. A retry
sends everything twice. A 3-page SMS costs triple. An imported list brings back people who asked
to stop. Spam filters and regulators punish all of these. This skill builds sending where those
failures are prevented in code, not left to staff discipline.

Files in `${CLAUDE_SKILL_DIR}/templates/`:

| File | |
|---|---|
| `outreach.ts` | Rules plus engine: compose, validate, skip reasons, preview, start, sweep, opt-out. Database-agnostic through the `OutreachStore` interface. |
| `providers.ts` | Senders for Termii, Twilio and Resend (fetch-based; they throw with the provider's reason). |
| `optOutRoute.ts` | The public `/stop/:code` page: GET shows it, POST acts on it (including one-click). |
| `schema.sql`, `schema.prisma` | The tables behind the store. |

`tests/outreach.test.ts` runs the whole engine against an in-memory `OutreachStore`. Use it as the
reference when implementing the store.

## First, check the basis for messaging

Before writing code, establish **who will be messaged and why they may be**. Ask the user if it
isn't clear:

- **Their own customers or users** about related products: usually fine with an opt-out (soft opt-in).
- **People who opted in** (a newsletter or marketing checkbox): fine.
- **Businesses at their published business contact details** (B2B prospecting): allowed in many
  places as a relevant one-to-one offer with an easy opt-out. Keep volumes low.
- **Bought, scraped or harvested consumer lists**: do not build sending for this. Explain that it
  breaks GDPR/PECR, TCPA (US SMS needs prior express written consent), CAN-SPAM and NDPA rules, and that
  providers suspend accounts for it. Offer a consent-based alternative.
- **Social media DMs** (Instagram, Facebook, X, TikTok, WhatsApp to non-customers): never automate
  them. No platform allows cold bulk DMs, and accounts get banned. Staff can open profiles and message
  people by hand.

Record the decision in the code (a comment where the audience query lives), so the next developer sees it.

## Steps

1. **Read the project.** Find the contacts table (leads, customers), the ORM, the job scheduler
   (node-cron, BullMQ, Vercel Schedules), how admin routes are protected, the audit log, and any
   existing SMS or email sender. Reuse the existing senders where you can, but wrap them so they **throw** on
   failure.
2. **Copy `outreach.ts`** into the backend. Fill `OutreachConfig`: `brand`, `optOutBaseUrl` (the
   public site), `whyYouGotThis` (one honest sentence), `postalAddress` (required for US email, good
   practice everywhere), caps, and `isMobile` for the country (`isNigerianMobile` is an example).
   Read the caps from the environment so ops can change them without a deploy.
3. **Schema.** Add the tables from `schema.prisma` or `schema.sql`, plus the three contact columns
   (`marketingOptOut`, `optOutAt`, `stopCode`). Create a migration.
4. **Implement `OutreachStore`** over the database. Mirror the `MemoryStore` in the tests. Critical points:
   - `claimRecipient` is one conditional UPDATE (`WHERE id = ? AND status = 'PENDING'`). Never read and then write.
   - `createBroadcast` runs in one transaction and writes the audit log entry (who started what, and the counts).
   - `addSuppressions` is an upsert that keeps the first reason.
   - Query in chunks of at most 1,000 ids.
5. **Senders.** Use `providers.ts` (or the project's existing client) for `Senders`. Keys come from env.
   Mask phone numbers in logs (`maskPhone`).
6. **Routes** (admin, behind auth):
   - `POST /broadcasts/preview` runs `validateContent`, builds the audience from the project's filters,
     then calls `previewBroadcast`. It returns who is skipped and why, the pages, the cost and a sample.
   - `POST /broadcasts` runs `startBroadcast`. Limit this to the most senior admin role.
   - `POST /broadcasts/:id/cancel` and `GET /broadcasts/:id` (counts by status and skip reason).
   - A staff action "mark as opted out" calls `optOut(store, id, 'Asked staff to stop')`. **There is no
     staff opt-in.** Only the person can opt back in, from their own link.
7. **Opt-out page.** Mount `optOutRoute.ts` on the public site at `/stop`, with `express.urlencoded` and a
   rate limit. Never opt someone out on GET: link scanners would unsubscribe people who never clicked.
8. **Scheduler.** Call `runSweep(store, cfg, senders)` every minute. Only one instance should run
   it; use the project's job lock if it runs on several servers.
9. **Admin UI.** The order is: compose → preview (willSend, skipped reasons, pages, cost, sample
   messages) → confirm → progress. The send button only appears after a preview of the same content.
   Show the SMS page count live while typing (`smsSegments`).
10. **Verify.** Port the key tests to the real store: two workers never double-send, an opt-out after
    start is skipped, a suppression blocks a re-imported contact, and the daily cap refuses. Then send one
    real SMS and one real email to yourself. Check the opt-out link, then one-click unsubscribe in Gmail.

## Rules that must not be weakened

- Every message carries an opt-out. Every email also carries the why, the sender and postal address, and the
  `List-Unsubscribe` + `List-Unsubscribe-Post` headers.
- Opt-outs are permanent and keyed by phone and email, not by contact id. Importing or recreating a contact
  never resubscribes it.
- Eligibility is checked twice: at preview/start and again at send time.
- A recipient stuck in SENDING is marked FAILED, never retried. A missed message beats a duplicate.
- The frequency cap applies across broadcasts, and the daily caps apply per channel.
- SMS is limited to a fixed number of pages, checked with the longest possible personalised names, and
  sent only to mobiles. Promotional SMS goes on the provider's promotional route. Never use the transactional
  or DND route to reach people who blocked promotions.
- **Email deliverability:** the sending domain needs SPF, DKIM and DMARC. Use a separate subdomain for
  marketing (e.g. `news.example.com`), so complaints don't hurt password-reset emails.
- Never fake results. Counts come from recipient rows. A provider's "accepted" is not "delivered" unless
  a delivery webhook says so.
