---
name: app-version-gate
description: Add forced and optional app updates to a mobile app. A public GET /app-version endpoint serves admin-editable min/latest versions, store links and release notes per platform, and an UpdateGate in the app blocks versions below the minimum, asks once below the latest, and never locks anyone out when the check fails. Use when the user wants to force an app update, show an update prompt, add "what's new" release notes, block old app versions, or set up versioning for a new Expo/React Native app. Also use when bumping a mobile app version.
---

# App version gate

Every mobile app needs a way to stop old versions (a broken build, an API change) and to tell
people a new version is out. This skill adds that across three places:

| Part | What it does |
|---|---|
| **Server** | `GET /app-version?platform=android\|ios` returns `{ min, latest, storeUrl, notes }`. It is public and needs no sign-in. |
| **Admin** | A form for each platform's min, latest, store link and "what's new". It validates the input and records who made each change. |
| **App** | `UpdateGate` in the root layout. Below `min` it blocks the app. Below `latest` it asks once. If the check fails, the app runs. |

Templates are in `${CLAUDE_SKILL_DIR}/templates/`. The rules live in one pure file,
`templates/shared/appVersion.ts`, which has tests in `tests/`. Copy that file into the
project rather than rewriting its rules.

## Steps

1. **Read the project first.** Find the backend framework, where settings are stored (a settings table,
   a key-value row or a config service), how admin routes are protected, the admin UI stack, and
   the app's root layout. Reuse what exists. Don't add a new settings system if one exists.
2. **Shared rules.** Copy `templates/shared/appVersion.ts` into the backend, and into the app too if it is a
   separate package. Do not change the rules. If the project needs something different, add to the file.
3. **Storage.** Store a `VersionSettings` value (`{ android: {...}, ios: {...} }`) with the defaults
   `DEFAULT_VERSION_SETTINGS` (`0.0.0`, so nobody is gated until an admin sets values). A single
   JSON setting row is enough. Add a migration if the project uses them.
4. **Server.** Adapt `templates/server/express.ts` or `templates/server/next-route.ts`:
   - The public route has **no auth** (a phone too old to sign in must still get an answer). Give
     it the same rate limit as other public reads.
   - The admin GET and PATCH routes go behind the existing admin guard. PATCH uses
     `applyVersionUpdate` and returns its error message as-is. Write an audit-log entry if the project
     has an audit log.
   - Match the project's response envelope. `readPolicy` in the app accepts both a bare policy and `{ data: policy }`.
5. **Admin UI.** Adapt `templates/admin/AppVersionSettings.tsx` to the admin's components and styles.
   Keep the help text that explains min versus latest.
6. **App.** For Expo, copy `templates/mobile/UpdateGate.tsx`, install `expo-application`
   (`npx expo install expo-application`), and mount `<UpdateGate apiUrl=... appName=... />` once in
   the root layout, above the navigator, so it covers every screen. Pass the app's theme
   colours. If the project has AsyncStorage, pass it as `storage` so "Not now" is remembered
   across launches. For other stacks (Flutter, Swift, Kotlin), port the component using the same
   rules: check at launch and on returning to the foreground, time out after 8 seconds, and
   on any failure let the app run.
7. **Verify.** Run the backend tests if there are any. Then call the endpoint for both platforms. Then set
   `latest` above the installed version in a dev build and check that the prompt appears and "Not now"
   dismisses it. Then set `min` above it and check that the prompt cannot be closed. Finally, turn the API
   off and check that the app still opens.

## Rules that must not be weakened

- **A failed check never blocks.** Errors, timeouts, odd responses and web builds all show nothing.
- **Each platform has its own values.** iOS review can lag days behind Android. Setting `latest` for
  iOS before the build is live would send people to a store page without the update.
- **No minimum version without a store link.** Blocking people with no way to update locks them out for good.
- **A new `latest` needs its own release notes.** The admin is refused until they write what changed,
  and they cannot reuse the previous version's list.
- **Compare versions by number.** 1.10.0 is newer than 1.9.0. Use `compareVersions`, never string comparison.
- **Use the store build's version** (`expo-application`'s `nativeApplicationVersion`), not the JS
  bundle's version. Over-the-air updates do not change what the store installed.

## When bumping an app version

Whenever you bump the app's version (`app.json`/`app.config.ts` `version`, plus `versionCode` and
`buildNumber`), also produce the release notes: short, plain-language bullets of the new features
and bugs fixed since the previous version, taken from the commits or the diff. Put the
same bullets in three places:

1. The admin's "What's new" for that platform. Set it when the build is live in that store.
2. The store listing's "What's new" text.
3. Your summary to the user.

Never bump a version without them. Raise `min` only when old versions really cannot work, for
example after a breaking API change or a security fix. Tell the user that every person on an older version
will be blocked until they update.
