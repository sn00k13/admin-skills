# admin-skills

Claude Code skills for building and running the admin, operations and growth side of an app.
Each skill installs on its own. All of them are MIT licensed and need no npm packages beyond what your project already uses.

## Install

Add the marketplace once:

```
/plugin marketplace add sn00k13/admin-skills
```

Then install the skills you want:

```
/plugin install lead-finder@sn00k13-admin-skills
/plugin install app-version-gate@sn00k13-admin-skills
/plugin install ai-number-guard@sn00k13-admin-skills
/plugin install outreach-guardrails@sn00k13-admin-skills
```

## Skills

| Skill | What it does |
|---|---|
| [lead-finder](plugins/lead-finder) | Finds local businesses on Google Maps, reads their websites for contacts, scores them as sales leads and drafts outreach. Never sends anything. |
| [app-version-gate](plugins/app-version-gate) | Forced and optional mobile app updates: a public /app-version endpoint, per-platform admin settings with release notes, and an UpdateGate that never locks users out when the check fails. |
| [ai-number-guard](plugins/ai-number-guard) | Checks every number in an AI answer against the data it was given and flags made-up figures. TypeScript and Python. |
| [outreach-guardrails](plugins/outreach-guardrails) | Bulk SMS and email with preview, opt-out links, one-click unsubscribe, a permanent suppression list, caps, send-time re-checks and no double sends. |

## Layout

```
.claude-plugin/marketplace.json     the list of skills
plugins/<name>/
  .claude-plugin/plugin.json        name, version, description
  README.md                         setup and usage
  skills/<name>/SKILL.md            what Claude reads
  skills/<name>/scripts/            code and tests
```

To add a skill, create `plugins/<name>/` with that layout, then add an entry to `marketplace.json`
and a row to the table above.

## Development

```bash
npm test                                   # every skill's tests (Node 22.18+ runs the .ts tests directly)
npm run test:python                        # ai-number-guard's Python tests
claude plugin validate ./                  # the marketplace
claude plugin validate ./plugins/<name>    # one plugin
```

Bump `version` in a plugin's `plugin.json` when you change it. Installed copies only update when
the version changes.

## License

MIT. See [LICENSE](LICENSE).
