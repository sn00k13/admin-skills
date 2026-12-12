# app-version-gate

This skill adds forced and optional updates to a mobile app.

- **Below the minimum version:** the app is blocked until the person updates.
- **Below the latest version:** the app shows what's new and asks once. "Not now" lets them carry on.
- **If the check fails** (offline, server down, a bad response), the app runs normally.

An admin sets the values for each platform: min, latest, store link and release notes. The admin
form refuses changes that would hurt users:

- a minimum version with no store link
- a minimum above the latest
- a new latest version without its own release notes

```
/plugin marketplace add sn00k13/admin-skills
/plugin install app-version-gate@sn00k13-admin-skills
```

Then ask Claude something like *"add a force-update gate to this app"*. It reads your project and wires
in the endpoint, the admin form and the `UpdateGate`, reusing your settings storage, admin
authentication and theme.

## What's in the skill

| File | |
|---|---|
| `templates/shared/appVersion.ts` | The rules: version comparison, update state, policy parsing, admin validation. Pure and tested. |
| `templates/server/express.ts` | Express public route and admin routes |
| `templates/server/next-route.ts` | Next.js App Router equivalents |
| `templates/admin/AppVersionSettings.tsx` | Admin form with one column per platform |
| `templates/mobile/UpdateGate.tsx` | Expo / React Native gate (needs `expo-application`) |
| `tests/appVersion.test.ts` | `npm test` from the repo root |

## API

`GET /app-version?platform=android` returns:

```json
{ "min": "1.2.0", "latest": "1.4.0", "storeUrl": "https://play.google.com/store/apps/details?id=…", "notes": ["Faster checkout", "Fixed the login loop"] }
```

The endpoint is public and needs no sign-in, so that a phone too old to sign in still gets an answer.
