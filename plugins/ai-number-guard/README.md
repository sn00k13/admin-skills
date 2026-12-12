# ai-number-guard

This skill catches made-up numbers in AI answers. Every figure in a model's reply is checked against the data
the model was given. Anything not found there comes back as `unverified`, so your UI can flag it
rather than present it as fact.

```ts
verifyNumbers('Followers hit 5,200, up 4.3%.', { followers: 4700, growthPct: 4.25 })
// → { checked: 2, unverified: ['5,200'] }
```

It handles `4,700`, `4.7k`, `$1.2M`, rounding to the precision written, percentages against
fractions, and signs. It ignores dates, years, times, versions and list numbers. Derived figures
stay unverified on purpose. If you need totals or differences, compute them in code and include them
in the data.

```
/plugin marketplace add sn00k13/admin-skills
/plugin install ai-number-guard@sn00k13-admin-skills
```

Then ask Claude something like *"add the number guard to our AI summary feature"*. It finds the AI
call, adds the check and the prompt rule, and highlights unverified figures in the UI.

| File | |
|---|---|
| `templates/numberGuard.ts` | TypeScript / JavaScript |
| `templates/number_guard.py` | Python 3.9+ |
| `tests/` | `npm test` (TS), `python -m unittest discover -s plugins/ai-number-guard/skills/ai-number-guard/tests` (Python) |

The guard checks that numbers come from your data. It can't tell whether a sentence about them is
true, so keep a person reviewing high-stakes output.
