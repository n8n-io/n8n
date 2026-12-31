# Getting Started

## Installation

```bash
# Use directly with npx (zero install)
npx @n8n/cli workflow list

# Or install globally
npm install -g @n8n/cli
```

## Configuration

### Option 1: Browser sign-in (recommended)

```bash
n8n-cli login
```

The CLI asks for the URL of your instance and how you want to sign in. Press Enter to
select the browser. Approve access in n8n and select what the CLI can do. The CLI renews
the session automatically. In a non-interactive shell, the CLI does not ask and opens the
browser.

The CLI sends the name of your computer to the instance, for example
`n8n CLI (work-laptop)`, so that you can tell your computers apart.

Use `n8n-cli login --no-browser` when the browser is on another machine, for example
in an SSH session. The CLI prints a URL. After you approve access, the browser goes to
a page on `127.0.0.1` that does not load. Copy the full URL of that page into the
terminal.

If the instance does not support browser sign-in, the CLI asks for an API key. In a
non-interactive shell it stops with an error.

`n8n-cli logout` ends the session on the instance. It keeps the URL for the next login.

### Option 2: API key in the config file

```bash
n8n-cli config set-url https://my-n8n.app.n8n.cloud
n8n-cli config set-api-key n8n_api_xxxxx

# Verify
n8n-cli config show
```

You can also run `n8n-cli login` and select **API key**. The CLI asks for the same values
and checks them. `n8n-cli login --api-key` does not ask for the method.

Configuration is saved to `~/.n8n-cli/config.json` with restricted file permissions (`0600`).
It holds a browser sign-in or an API key, not both.

### Option 3: API key in environment variables

```bash
export N8N_URL=https://my-n8n.app.n8n.cloud
export N8N_API_KEY=n8n_api_xxxxx
```

### Option 4: API key in inline flags

```bash
n8n-cli --url=https://my-n8n.app.n8n.cloud --api-key=n8n_api_xxxxx workflow list
```

### Resolution order

The CLI resolves configuration in this priority order:

1. Command-line flags (`--url`, `--api-key`, `--api-endpoint`)
2. Environment variables (`N8N_URL`, `N8N_API_KEY`, `N8N_PUBLIC_API_ENDPOINT`)
3. Config file (`~/.n8n-cli/config.json`)

A browser sign-in works only for the instance that you signed in to.

### Custom public API endpoint

The CLI sends requests to `<url>/api/v1` by default. If the instance sets
`N8N_PUBLIC_API_ENDPOINT` (for example `custom-api`), give the CLI the same value.
Use one of these options:

```bash
n8n-cli config set-api-endpoint custom-api
export N8N_PUBLIC_API_ENDPOINT=custom-api
n8n-cli workflow list --api-endpoint=custom-api
```

`n8n-cli login` saves the API endpoint with the URL. For a browser sign-in, give a
custom endpoint with `--api-endpoint` or `N8N_PUBLIC_API_ENDPOINT`. With `--api-key`,
the CLI asks for the endpoint when you do not give it.

If the URL already ends in the API path, the CLI uses it as is. For example,
`--url=https://n8n.example.com/custom-api/v1 --api-endpoint=custom-api` sends
requests to `https://n8n.example.com/custom-api/v1`. A URL that ends in
`/api/v1` is always used as is.

## Your first commands

```bash
# List all workflows
n8n-cli workflow list

# Get a specific workflow as JSON
n8n-cli workflow get 1234 --format=json

# List failed executions
n8n-cli execution list --status=error --limit=5

# Create a tag
n8n-cli tag create --name=production
```

## Output formats

Every command supports three output formats:

| Format | Flag | Use case |
|--------|------|----------|
| Table | `--format=table` (default) | Human-readable terminal display |
| JSON | `--format=json` | Piping to `jq`, programmatic use |
| ID-only | `--format=id-only` | Piping to `xargs`, scripting |

```bash
# Human reads a table
n8n-cli workflow list

# AI agent or script gets JSON
n8n-cli workflow list --format=json | jq '.[] | select(.active) | .id'

# Pipe IDs to deactivate all workflows
n8n-cli workflow list --format=id-only | xargs -I{} n8n-cli workflow deactivate {}
```

## AI agent skills

The CLI ships with a skill that teaches AI coding agents how to use `n8n-cli`.

```bash
# Claude Code (installs to .claude/skills/n8n-cli/ in the current project)
n8n-cli skill install

# Claude Code (global — installs to ~/.claude/skills/n8n-cli/)
n8n-cli skill install --global

# Cursor (appends to .cursorrules)
n8n-cli skill install --target=cursor

# Windsurf (appends to .windsurfrules)
n8n-cli skill install --target=windsurf
```

Then use `/n8n-cli` in Claude Code to load the skill.

## Getting help

Every command has built-in help:

```bash
n8n-cli --help
n8n-cli workflow --help
n8n-cli workflow list --help
```
