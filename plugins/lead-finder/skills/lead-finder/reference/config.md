# Configuring the lead finder

Put `lead-finder.config.json` in the folder you run from (or pass `--config <file>`). Anything you
leave out falls back to the defaults in `scripts/lib/config.mjs`. Start from `config.example.json`,
or from `presets/nigeria-delivery.json` for a Nigerian delivery business.

## `business`: who you are (used in the drafts)

| Field | Meaning |
|---|---|
| `name` | Your company name. Required. |
| `senderName` | The person signing the messages. Leave empty to write as "the <name> team". |
| `pitch` | One or two sentences on what you offer. Required. |
| `callToAction` | The next step you ask for. |
| `emailSubject` | The subject line. |
| `link` | Your sign-up, booking or price-list link. |

`pitch`, `callToAction` and `emailSubject` can use these placeholders:
`{name}` (the business), `{place}` (its area, or else its city), `{city}`, `{category}` (the
category's plural, e.g. "bakeries"), `{brand}` (your name) and `{link}`.

Only state facts in the pitch that are true for every business you contact. The drafts add a
line on where the business was found and how to decline. Keep those lines.

## `search`

`regionCode` is a two-letter country code (`US`, `GB`, `NG`) that biases Google's results.
`languageCode` is the language of the results. `countryName` is removed from the end of a place
phrase ("Ikeja, Nigeria" → city Ikeja).

## `phone`

Numbers are converted to international (E.164) form, such as `+14155550100`.

| Country | `countryCode` | `nationalPrefix` | `nationalDigits` |
|---|---|---|---|
| US / Canada | `"1"` | `""` | `[10, 10]` |
| UK | `"44"` | `"0"` | `[9, 10]` |
| Nigeria | `"234"` | `"0"` | `[7, 10]` |
| Kenya | `"254"` | `"0"` | `[9, 9]` |
| South Africa | `"27"` | `"0"` | `[9, 9]` |
| India | `"91"` | `"0"` | `[10, 10]` |

`nationalDigits` is the length after the national prefix, as `[minimum, maximum]`.

## `categories`: what you are looking for

The list is checked in order, and the first match wins. Put the more specific trades first, so
that "cake shop" is matched as a bakery before a broad "shop" category.

| Field | Meaning |
|---|---|
| `id` | A short key that appears in the output. |
| `label` | Shown in score reasons ("Bakery: a category you target"). |
| `plural` | Used in drafts ("We are reaching out to bakeries in ..."). |
| `keywords` | Words in the request or the business name, as regex fragments matched as whole words, case-insensitive: `"baker(y\|ies)"`, `"cakes?"`. |
| `placeTypes` | Google place types ([list](https://developers.google.com/maps/documentation/places/web-service/place-types)). `*` is a wildcard: `"*_restaurant"` matches `italian_restaurant`. |

`categoryNameBlockTypes` lists Google types that must never be categorised from the business name.
For example, a `gas_station` called "X Gas" is not a cooking-gas seller.

## `knownCities`

These are cities to recognise at the end of a place phrase with no comma: "Wuse 2 Abuja" is read
as area Wuse 2 and city Abuja. With a comma ("Old Town, Springfield"), no list is needed.

## Signals: `competitors` and `fitKeywords`

`competitors` (a `name` plus a regex `pattern`) are detected on the business's website. A business
already using a competitor scores +10, because it is used to working with a service like yours.

`fitKeywords` are regex fragments that show a good fit when they appear on the website, such as
"delivery", "wholesale" or "catering". Any match scores +10. That 10 is also earned when Google
lists the business as offering delivery.

## How the score works (out of 100)

| Part | Points |
|---|---|
| Category matches one of yours | 20 |
| In the city you asked for (only when you named one) | 10 |
| Google rating: 4.5+ / 4.0+ / 3.5+ | 15 / 12 / 6 |
| Review count: 200+ / 50+ / 10+ / 1+ | 15 / 11 / 6 / 2 |
| Delivery on Google, or a fit keyword on the website | 10 |
| Uses a competitor | 10 |
| Takes orders on WhatsApp, or has a WhatsApp number | 5 |
| Phone number found | 10 |
| Email found | 5 |

A business that is closed scores 0. A value that was not recorded scores 0 and is listed as
"not recorded", never guessed. To change the weights, edit `scoreProspect` in
`scripts/lib/rules.mjs` and its tests.

## `userAgent`

This is sent when reading business websites. Use a name that identifies your tool, ideally with
a URL where site owners can find out who you are.
