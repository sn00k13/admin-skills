# outreach-guardrails

This skill builds bulk SMS and email sending where the usual failures are prevented in code:

| Failure | Prevented by |
|---|---|
| People messaged after they opted out | A suppression list keyed by phone and email, checked again at send time |
| An imported or recreated contact gets resubscribed | Suppressions don't depend on the contact record |
| A retry or a second worker sends everything twice | Each recipient is claimed before sending; interrupted sends are failed, not retried |
| One person messaged by every campaign | A frequency cap across broadcasts |
| A runaway send | Per-channel daily caps and a maximum audience size |
| A "2-page" SMS that costs 3 | The page count is checked with the longest names and the opt-out link added |
| Spam folder, or one-click unsubscribe missing | `List-Unsubscribe` and `List-Unsubscribe-Post` headers, plus the why, the sender and the address in every email |
| People unsubscribed by link scanners | The opt-out page acts only on POST |

```
/plugin marketplace add sn00k13/admin-skills
/plugin install outreach-guardrails@sn00k13-admin-skills
```

Then ask Claude something like *"add SMS and email broadcasts to our admin"*. It first checks who you
will be messaging and on what basis, then wires the engine into your database, scheduler and admin.

| File | |
|---|---|
| `templates/outreach.ts` | Rules and engine, with a database-agnostic `OutreachStore` interface |
| `templates/providers.ts` | Termii, Twilio and Resend senders |
| `templates/optOutRoute.ts` | Public `/stop/:code` page with one-click support |
| `templates/schema.sql`, `schema.prisma` | Tables |
| `tests/outreach.test.ts` | 21 tests running the engine against an in-memory store |

This skill won't help send to bought or scraped consumer lists, or automate social media DMs. Both
break anti-spam law and get provider accounts suspended.
