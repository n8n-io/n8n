# @n8n/cli

> Client CLI for n8n. Manage workflows, executions, credentials, and more from the terminal.

A lightweight, zero-dependency CLI that talks to any n8n instance via its public API. Designed for humans, scripts, and AI coding agents alike.

## Installation

```bash
# Use directly with npx (zero install)
npx @n8n/cli workflow list

# Or install globally
npm install -g @n8n/cli
```

## Configuration

### Browser sign-in (recommended)

```bash
n8n-cli login
n8n-cli login --url=https://my-n8n.app.n8n.cloud   # does not ask for the URL
n8n-cli login --no-browser                         # when the browser is on another machine
```

The CLI asks if you want to use the browser or an API key. Press Enter to select the
browser. You approve access in n8n and select what the CLI can do. The CLI renews the
session automatically. `n8n-cli logout` ends it. If the instance does not support
browser sign-in, the CLI asks for an API key.

### API key

Use an API key for CI and scripts. `n8n-cli login --api-key` asks for the URL and
the key, or you can set them directly:

```bash
n8n-cli config set-url https://my-n8n.app.n8n.cloud
n8n-cli config set-api-key n8n_api_xxxxx
n8n-cli config show
```

Configuration is saved to `~/.n8n-cli/config.json` with restricted file permissions (`0600`).
It holds a browser sign-in or an API key, not both.

### Environment variables

```bash
export N8N_URL=https://my-n8n.app.n8n.cloud
export N8N_API_KEY=n8n_api_xxxxx
```

### Inline flags

```bash
n8n-cli --url=https://my-n8n.app.n8n.cloud --api-key=n8n_api_xxxxx workflow list
```

### Resolution order

1. Command-line flags (`--url`, `--api-key`, `--api-endpoint`)
2. Environment variables (`N8N_URL`, `N8N_API_KEY`, `N8N_PUBLIC_API_ENDPOINT`)
3. Config file (`~/.n8n-cli/config.json`)

A browser sign-in works only for the instance that you signed in to.

### Custom public API endpoint

The CLI sends requests to `<url>/api/v1` by default. If the instance sets
`N8N_PUBLIC_API_ENDPOINT`, give the CLI the same value:

```bash
n8n-cli config set-api-endpoint custom-api   # config file
export N8N_PUBLIC_API_ENDPOINT=custom-api    # environment variable
n8n-cli workflow list --api-endpoint=custom-api   # flag
```

`n8n-cli login` saves the API endpoint with the URL. For a browser sign-in, give a
custom endpoint with `--api-endpoint` or `N8N_PUBLIC_API_ENDPOINT`. With `--api-key`,
the CLI asks for the endpoint when you do not give it.

If the URL already ends in the API path, the CLI uses it as is. For example,
`--url=https://n8n.example.com/custom-api/v1 --api-endpoint=custom-api` sends
requests to `https://n8n.example.com/custom-api/v1`. A URL that ends in
`/api/v1` is always used as is.

## Commands

| Topic | Commands |
|-------|----------|
| `workflow` | `list`, `get`, `create`, `update`, `delete`, `activate`, `deactivate`, `tags`, `transfer` |
| `execution` | `list`, `get`, `retry`, `stop`, `delete` |
| `credential` | `list`, `get`, `schema`, `create`, `delete`, `transfer` |
| `project` | `list`, `get`, `create`, `update`, `delete`, `members`, `add-member`, `remove-member` |
| `tag` | `list`, `create`, `update`, `delete` |
| `variable` | `list`, `create`, `update`, `delete` |
| `data-table` | `list`, `get`, `create`, `delete`, `rows`, `add-rows`, `update-rows`, `upsert-rows`, `delete-rows` |
| `user` | `list`, `get` |
| `config` | `set-url`, `set-api-key`, `set-api-endpoint`, `show` |
| `promotion-provider` | `list`, `get`, `create`, `update`, `delete`, `list-repositories`, `list-branches` |
| `promotion-environment` | `list`, `get`, `create`, `update`, `delete`, `connect`, `disconnect`, `list-changes`, `list-apply-changes`, `promote-check`, `promote`, `promote-selection`, `apply`, `apply-continue`, `apply-selection`, `apply-selection-continue`, `list-projects`, `list-missing-projects`, `create-missing-projects`, `add-project`, `remove-project` |
| `promotion-review` | `list`, `get` |
| `source-control` | `pull` |
| `package` | `export`, `import` _(beta)_, `import-selection` _(beta)_ |
| `skill` | `install` |
| `audit` | _(top-level)_ |
| `login` / `logout` | _(top-level)_ |

Every command supports `--help` for detailed usage.

Use `package export --agent-id=<id>` to export Agents. Repeat `--agent-id` to
select several Agents, or combine it with `--workflow-id` and `--folder-id`.
Import the archive with `package import --file=<file.n8np>`. The shared
`--conflict-policy`, `--id-policy`, and `--publishing-policy` settings apply to
both Agents and workflows. `--conflict-policy` also applies to the skills of
imported Agents. Only `source` is supported for `--id-policy`.
Use `package export --skill-id=<id>` for selected project or instance Skills.
Use `--include-skills` with `--project-id` to include all project Skills.
Import with `package import --file=<file.n8np>`. Use `--skill-id` to select Skills
and `--delete-skill-id` for explicit removals. `package import-selection` accepts
`--selected-skill-ids` and `--deleted-skill-ids`. Skill updates use
`--conflict-policy`. Published pins remain unchanged.
See [package commands](docs/commands/package.md)
for scopes, defaults, and examples. Agent packages use the ordinary import command.

`promotion-environment promote`, `promote-selection`, `apply-continue`, and
`apply-selection-continue` stop with exit code `4` when workflows have missing
dependencies that need a confirmation. They list the dependencies and change
nothing. Pass `--confirm-missing-dependencies` to continue without them. See
[Confirm missing dependencies](docs/commands/promotions.md#confirm-missing-dependencies).

## Output formats

All commands support three output formats via `--format`:

| Format | Flag | Use case |
|--------|------|----------|
| Table | `--format=table` (default) | Human-readable terminal output |
| JSON | `--format=json` | Piping to `jq`, programmatic use |
| ID-only | `--format=id-only` | Piping to `xargs`, scripting |

```bash
# Human-readable table
n8n-cli workflow list

# JSON for scripts
n8n-cli workflow list --format=json | jq '.[] | select(.active) | .id'

# Pipe IDs into another command
n8n-cli workflow list --format=id-only | xargs -I{} n8n-cli workflow deactivate {}
```

## AI agent integration

The CLI ships with a skill file that teaches AI coding agents how to use it.

```bash
# Claude Code (project-level)
n8n-cli skill install

# Claude Code (global)
n8n-cli skill install --global

# Cursor
n8n-cli skill install --target=cursor

# Windsurf
n8n-cli skill install --target=windsurf
```

## Development

```bash
# Build
pnpm build

# Watch mode
pnpm dev

# Run tests
pnpm test

# Lint & typecheck
pnpm lint
pnpm typecheck
```

## License

See [LICENSE.md](LICENSE.md) for details.

Project Preferences, including those in personal projects, instance Preferences,
and your own personal Preferences can travel in packages.
See [Preferences](docs/commands/package.md#preferences) for scope,
permission, protection, and format requirements.

| Package flag | Purpose |
| --- | --- |
| `export --preference-id=<uuid>` | Export a selected shared or personal Preference. Personal Preferences must belong to you. Repeat for more IDs. |
| `export --project-id=<id> --include-preferences=true` | Include Preferences from a team or personal project. |
| `import --preference-conflict-policy=replace` | Explicitly replace changed content for matching IDs. |
| `import-selection --selected-preference-ids=<uuid>` | Import only selected Preferences. |
| `import --deleted-preference-ids=<uuid>` | Remove explicit destination rows. Also works with `import-selection`. |
