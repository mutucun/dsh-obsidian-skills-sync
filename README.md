# Obsidian Skills Sync

A DSH Host-only bundle that keeps the official [Obsidian Agent Skills](https://github.com/obsidianmd/obsidian-skills) synchronized into `~/.agents/skills`.

## Source and attribution

All skill content synced by this plugin comes from the upstream repository:

- Upstream: [obsidianmd/obsidian-skills](https://github.com/obsidianmd/obsidian-skills)
- Upstream license: [MIT](https://github.com/obsidianmd/obsidian-skills/blob/main/LICENSE)
- Synced paths: `plugins/obsidian/skills/*`

This repository contains only the DSH sync bundle. It does not claim authorship of the Obsidian skills; it downloads and installs the upstream files at the commit SHA recorded by this plugin. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for the upstream license notice. The sync bundle itself is MIT licensed; see [LICENSE](LICENSE).

## Behavior

- Checks `https://api.github.com/repos/obsidianmd/obsidian-skills/commits/main` on activation and every 30 minutes by default.
- Downloads raw files from the matching commit SHA.
- Replaces only skill directories that contain `SKILL.md` in `plugins/obsidian/skills/` upstream.
- Leaves unrelated skills such as `hindsight-coding-agent` untouched.
- Backs up the previous managed directories under `~/.dsh/obsidian-skills-sync/backups/` before replacement.
- Stores the last SHA and file digests in `~/.dsh/obsidian-skills-sync/state.json`.

## Commands

- `/obsidian-skills-sync now` — force a sync
- `/obsidian-skills-sync check` — compare local SHA with GitHub
- `/obsidian-skills-sync status` — show local sync state

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `repo` | `obsidianmd/obsidian-skills` | GitHub repository |
| `ref` | `main` | Branch or tag |
| `targetDir` | `~/.agents/skills` | Shared Agent Skills directory |
| `intervalMinutes` | `30` | Poll interval |
| `autoSync` | `true` | Enable timer polling |
| `syncOnStart` | `true` | Sync shortly after activation |
| `keepBackup` | `true` | Back up replaced skill directories |

Set `GITHUB_TOKEN` in the environment to raise the GitHub API rate limit. The plugin does not ask for or store tokens.
