# admin-skills

Claude Code skills for building and running the admin, operations and growth side of an app.
Each skill installs on its own. All of them are MIT licensed and have no npm dependencies.

## Install

Add the marketplace once:

```
/plugin marketplace add sn00k13/admin-skills
```

Then install the skills you want:

```
/plugin install lead-finder@sn00k13-admin-skills
```

## Skills

| Skill | What it does |
|---|---|
| [lead-finder](plugins/lead-finder) | Finds local businesses on Google Maps, reads their websites for contacts, scores them as sales leads and drafts outreach. Never sends anything. |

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
npm test                                   # every skill's tests
claude plugin validate ./                  # the marketplace
claude plugin validate ./plugins/<name>    # one plugin
```

Bump `version` in a plugin's `plugin.json` when you change it. Installed copies only update when
the version changes.

## License

MIT. See [LICENSE](LICENSE).
