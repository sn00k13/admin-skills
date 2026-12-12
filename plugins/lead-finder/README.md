# Lead finder: a Claude Code skill

Ask Claude for something like *"find 20 bakeries in Austin with 50+ reviews"* and get back a scored
list of local businesses with contact details and ready-to-edit outreach drafts.

1. **Search:** the request goes to Google Places (Text Search). Rating and review thresholds in
   the request are applied.
2. **Enrich:** each business's own website is read for email, phone, WhatsApp, Instagram,
   Facebook, TikTok, X and YouTube. Only the home page and at most one contact/about page are read.
3. **De-duplicate:** businesses you already work with (from an optional CSV) are set aside.
4. **Score:** each business gets a fit score from 0 to 100, with the reasons shown.
5. **Draft:** a WhatsApp message, an email and a call script, built only from facts that were found.
6. **Save:** results are written to JSON and CSV. The CSV opens in Excel or Google Sheets.

**It never sends anything.** You review each lead and contact the business yourself.

## Install

### As a Claude Code plugin (recommended)

In Claude Code:

```
/plugin marketplace add sn00k13/admin-skills
/plugin install lead-finder@sn00k13-admin-skills
```

### By hand

Copy `skills/lead-finder` to your personal skills folder:

```bash
git clone https://github.com/sn00k13/admin-skills
cp -r admin-skills/plugins/lead-finder/skills/lead-finder ~/.claude/skills/lead-finder
```

On Windows, the folder is `C:\Users\<you>\.claude\skills\lead-finder`.

### Without Claude

The script also runs on its own, from the `plugins/lead-finder` folder:

```bash
node skills/lead-finder/scripts/find-leads.mjs --query "bakeries in Austin" --stub
```

## Setup

1. **Node.js 18.17 or newer.** There are no npm packages to install.
2. **A Google Places API key:**
   - In [Google Cloud Console](https://console.cloud.google.com/), create a project and turn on billing.
   - Enable **Places API (New)**.
   - Under *APIs & Services → Credentials*, create an API key. Restrict it to Places API (New).
   - Set it in your environment. Never commit it.
     ```bash
     export GOOGLE_PLACES_API_KEY=your-key          # macOS / Linux / Git Bash
     setx GOOGLE_PLACES_API_KEY your-key            # Windows (open a new terminal afterwards)
     ```
3. **Your config:** copy `skills/lead-finder/config.example.json` to `lead-finder.config.json` in
   the folder you work in. Fill in your business name, pitch, link, country and the categories
   you target. For Nigeria, start from `presets/nigeria-delivery.json`. All fields are described in
   [reference/config.md](skills/lead-finder/reference/config.md).

To try it without a key, add `--stub`. Every business it returns is made up and named "TEST ...".

## Usage

```bash
node skills/lead-finder/scripts/find-leads.mjs --query "pharmacies in Wuse 2 Abuja rated 4+" --max 40 --exclude customers.csv
```

| Option | |
|---|---|
| `--query` | What to look for, in plain language (required) |
| `--max` | 1-60, default 20 |
| `--exclude` | CSV of businesses you already know (`name, city, phone, email`) |
| `--min-score` | Hide leads below this score |
| `--no-websites` | Skip website reading |
| `--config` | Config file path (default `./lead-finder.config.json`) |
| `--out` | Output folder (default `./lead-finder-output`) |
| `--stub` | Made-up TEST data |
| `--json` | Print the full JSON result |

## Cost

Google bills Text Search per request, and one request returns up to 20 businesses. A run with
`--max 60` makes at most 3 requests. Check current prices on
[Google's pricing page](https://developers.google.com/maps/billing-and-pricing/pricing) and set a
budget alert in Google Cloud. Reading websites costs nothing.

## Using it responsibly

- Contact details on a business website are published for customers. Contacting a business
  one-to-one about a relevant offer is normal. Bulk or automated messaging is not.
- Spam and data-protection laws apply to your outreach. Examples are GDPR/PECR (UK/EU),
  CAN-SPAM and TCPA (US), and NDPA (Nigeria). Every draft says where the business was found and
  how to opt out. Honour opt-outs and keep a do-not-contact list (`--exclude` works for this).
- Google's terms limit how long you may store Places data. Use the results for outreach, not to
  build a permanent copy of Google Maps.
- The tool never guesses. A missing contact, rating or review count is shown as not recorded.
- Websites are read politely: two pages at most, four at a time, with a clear User-Agent.
  Private and internal network addresses are refused.

## Development

```bash
npm test     # from the repo root: 36 unit tests for the pure rules (node:test, no dependencies)
```

- `skills/lead-finder/scripts/lib/rules.mjs`: request parsing, categories, phones, contact
  extraction, scoring, matching and drafts. These are pure and unit-tested.
- `skills/lead-finder/scripts/lib/places.mjs`: Google Places client, plus the stub.
- `skills/lead-finder/scripts/lib/enrich.mjs`: the website reader, with public-host checks on
  every redirect.
- `skills/lead-finder/scripts/find-leads.mjs`: the CLI.

Before publishing a new version, run `claude plugin validate ./plugins/lead-finder` and `claude plugin validate ./`, and update `version` in
`.claude-plugin/plugin.json`.

## License

MIT. See [LICENSE](../../LICENSE).
