---
name: ai-number-guard
description: Check every number in an AI model's answer against the data it was given, and flag any figure that is not there instead of showing it as fact. Use when building or reviewing an AI feature that summarises, explains or reports on data (analytics summaries, report writers, dashboards that "explain these numbers", AI insights, chat over a database), or when the user is worried about an AI making up statistics or hallucinating numbers. TypeScript and Python.
---

# AI number guard

Language models are fluent with numbers they were never given. They make up a growth rate, round
4,213 into "about 5,000", or do arithmetic wrong. In a product, a made-up figure looks exactly
like a real one. This skill adds a check: **every number in the reply must appear in the data the
model was sent.** Anything else is returned as `unverified`, and the UI shows it as such.

Files in `${CLAUDE_SKILL_DIR}/templates/`:
- `numberGuard.ts` for TypeScript and JavaScript
- `number_guard.py` for Python 3.9+

Both are pure, have no dependencies, follow the same rules, and are tested in `tests/`.

## How matching works

| Reply says | Facts contain | Result |
|---|---|---|
| `4,700`, `4700`, `4.7k` | `4700` | verified |
| `4.3%` | `4.25` | verified (rounded to the precision written) |
| `$1.2M` | `1234567` | verified (abbreviations use significant figures) |
| `12%` | `0.12` | verified (a percentage matches a fraction) |
| `fell 5%` | `-5` | verified (the sign is ignored; the wording carries the direction) |
| `470 more than before` | `4700` and `4230` | **unverified**, because derived figures are left to the reader on purpose |
| `5,200` | nothing close | **unverified** |

Dates, years, clock times, version numbers, `Q3`/`H1` and `1.`/`2)` list markers are not treated as claims.
Numbers inside strings in the facts count (`"230 followers"`). `allow: [100]` permits fixed numbers
such as "out of 100".

## Steps

1. **Find the AI call.** Locate where the feature builds the data it sends to the model and where it reads
   the reply. The guard runs on the server, after the reply arrives and before it is shown or stored.
2. **Send the facts as structured data.** Put the figures in one object (JSON in the prompt or a
   tool result) and keep a reference to that **same object** for the check. Never check against a
   different copy, or against the database.
3. **Tell the model the rule** in the system prompt, along these lines: *"Only use numbers that appear in the
   data provided. Do not calculate new figures, estimate or round beyond one decimal place. If
   something cannot be answered from the data, say so."* The guard is the backstop, not the only
   defence.
4. **Run the check.**
   ```ts
   import { verifyNumbers } from './numberGuard';
   const { checked, unverified } = verifyNumbers(replyText, facts);
   ```
   ```python
   from number_guard import verify_numbers
   result = verify_numbers(reply_text, facts)
   ```
   When the reply is structured (JSON with several text fields), join the fields that readers see
   and check that string.
5. **Show the result. Don't hide the reply.** Return `unverified` with the answer. In the UI, highlight
   those figures with `markUnverified` / `mark_unverified`, using `<mark>` with a tooltip such as "Not in
   the data: check before using". Add one line under the answer, e.g. "2 figures could not be
   checked against the data". Keep the original reply text unchanged.
6. **Log the count, not the content.** Record `checked` and `unverified.length` with the usage log, so
   you can see how often the model invents numbers. Don't log the reply or the facts unless the project
   already has a policy for storing that data.
7. **Test it.** Add a test that feeds a known facts object and a reply containing one invented figure,
   and asserts exactly that figure comes back.

## Rules

- **Never silently fix or delete a number.** Flag it and let the reader decide.
- **Do not add tolerance** ("within 5%"). A close-but-wrong figure is exactly the failure this catches.
  If the product needs derived figures (totals, differences), **compute them in code**, add them to the facts
  and send them to the model. Then they verify.
- **Only aggregate data goes to the model.** If the facts object contains personal data (names,
  emails, phone numbers, ids), strip it before sending. The guard does not need it.
- The guard checks that numbers come from the data. It does not check that a statement about them is
  true: "sales rose" over falling sales still passes. For high-stakes output, keep a person reviewing
  before anything is acted on.
