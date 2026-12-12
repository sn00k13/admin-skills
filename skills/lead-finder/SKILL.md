---
name: lead-finder
description: Find local businesses on Google Maps, read each one's own website for email, phone, WhatsApp and social profiles, score how well each fits as a sales lead (0-100, with reasons), and draft first-contact WhatsApp, email and call scripts. Use when the user asks to find, prospect or research leads, local businesses, vendors, merchants, partners or B2B customers in a place, e.g. "find 20 bakeries in Austin with 50+ reviews". Never sends messages.
allowed-tools: Bash(node "${CLAUDE_SKILL_DIR}/scripts/find-leads.mjs" *)
---

# Lead finder

Turns a plain-language request into a scored list of local businesses with contact details and
ready-to-edit outreach drafts. Results are written to JSON and CSV. **Nothing is ever sent.**
The user reviews every lead and sends any message themselves.

## Before the first run

1. **Node 18+** must be installed (`node -v`). There are no npm dependencies.
2. **Google key:** the user needs `GOOGLE_PLACES_API_KEY` set in their environment, with
   "Places API (New)" enabled in Google Cloud. If it is missing, offer a `--stub` run (made-up
   TEST businesses) so they can see how the tool works, and point them to the README's setup section.
   Never ask the user to paste the key into the chat. Never write it into a file in the repo.
3. **Config:** look for `lead-finder.config.json` in the current folder. If there is none, help
   the user make one by copying `${CLAUDE_SKILL_DIR}/config.example.json` (or
   `${CLAUDE_SKILL_DIR}/presets/nigeria-delivery.json` for Nigeria) and filling in their
   business name, pitch, link, country and categories. See `${CLAUDE_SKILL_DIR}/reference/config.md`.
   Without a config, drafts say "Your Company".

## Running it

```bash
node "${CLAUDE_SKILL_DIR}/scripts/find-leads.mjs" --query "<the user's request>" [options]
```

| Option | Use |
|---|---|
| `--max <n>` | 1-60 businesses, default 20. Google bills one request per 20. |
| `--exclude <file.csv>` | Businesses the user already works with (columns `name, city, phone, email`). These are set aside. |
| `--min-score <n>` | Hide leads below this score. |
| `--no-websites` | Skip reading websites (faster, fewer contacts). |
| `--config <file>` | A config file other than `./lead-finder.config.json`. |
| `--out <dir>` | Output folder, default `./lead-finder-output`. |
| `--stub` | Made-up TEST data, no key, no cost. |
| `--json` | Print the full result to stdout instead of the summary table. |

Pass the user's request as written: rating and review thresholds in it ("rated 4+", "50+ reviews")
are understood and applied. Keep `--max` at 20 unless the user asks for more, and say how many
billable requests a larger run makes before you start it.

## Presenting results

- Show the summary table, then the top leads with their score **and the reasons behind it**.
- Say where the files were saved. The CSV opens in Excel or Google Sheets.
- A missing value is shown as "Not recorded" or "No email found". **Never guess or fill in a
  contact detail, rating or review count**, and never invent one to make a lead look better.
- Results from `--stub` are made up. Say so clearly every time.
- Mention leads set aside as already known, so the user knows they were not lost.

## Drafts and outreach

Each lead has `drafts.whatsapp`, `drafts.emailSubject`, `drafts.emailBody` and `drafts.callScript`,
built only from facts that were found. If the user asks you to personalise a draft:

- Do not add numbers, claims, prices or facts that are not in the lead data or the config.
- Keep the line saying where the business was found (Google) and the line saying how to decline.
- Keep the user's link unchanged.

Do **not** send messages, automate WhatsApp, DM social profiles, or build bulk messaging from
these results. Contact details on a business website were published for customers, not
for mass marketing. Spam and data-protection laws (for example GDPR, NDPA, CAN-SPAM, TCPA)
apply to the user's outreach. Remind the user of this once if they ask about sending in bulk.

## When something goes wrong

- `Set GOOGLE_PLACES_API_KEY`: the key is missing. Offer `--stub` and the README setup steps.
- `Google Places request failed: ...`: usually the API is not enabled, billing is off, or the key
  is restricted. Relay Google's message.
- Few emails found: many small businesses only list a phone or a social profile. That is expected.
  Do not "find" emails some other way.
- `config problems`: fix the listed fields in `lead-finder.config.json`.
