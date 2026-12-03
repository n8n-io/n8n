# @n8n/connectors-ui

The frontend of n8n Connectors. It is a Vue 3 single-page app that uses `@n8n/design-system`.

## Develop

1. Start the server (`@n8n/connectors-server`) on `http://localhost:5680`.
2. Run `pnpm dev` in this folder.
3. Open `http://localhost:5681`.

The dev server sends these paths to the server: `/api`, `/mcp`, `/registry`, and the
OAuth paths `/authorize`, `/token`, `/register`, `/revoke` and `/.well-known`.
Set `CONNECTORS_SERVER_URL` to use a different server URL.

The app reads `@n8n/design-system` from its `dist`. Build it first in a new checkout:
`pnpm turbo run build --filter=@n8n/connectors-ui^...`.

## Build

`pnpm build` writes the app to `dist/`. The server serves `dist/` as static files at `/`.
Every other `GET` path that is not a server path (see the list above) must return
`dist/index.html`, because the app uses history-mode routing.

## Pages

| Route                           | Page                                                                                                                          |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `/agent`                        | Connect your agent: the MCP URL, config snippets, connected agents and personal access tokens. The landing page after sign-in |
| `/catalog`, `/catalog/:slug`    | The catalog. The detail page has the tool switches and the provenance of each item                                            |
| `/connections`                  | Connections. Each integration has one default connection                                                                      |
| `/activity`                     | Tool calls, with filters for the agent and the status                                                                         |
| `/n8n-instances`, `/registries` | n8n instances to import credentials from, and registries                                                                      |
| `/connect/:code`                | A connect link from an agent. Connect one integration, then go back to the agent                                              |
| `/oauth/approve?request=<id>`   | Approve or deny an agent. The server sends the browser here during OAuth                                                      |
| `/signin`                       | Sign in, or set up the owner account                                                                                          |

`/connect/*` and `/oauth/approve` need a session but show without the sidebar. Without a
session, the app opens `/signin?redirect=<path>` and returns to the path after sign-in.
The app accepts only relative paths on the same origin as `redirect`.

## Structure

- `src/api/`: a typed `fetch` client for the REST API. The types come from `@n8n/connectors-manifest`.
- `src/composables/`: session, catalog cache, toasts, and confirm dialogs.
- `src/i18n/en.ts`: all UI text. Use `t()` from `src/i18n`.
- `src/views/`: one view for each page. `src/components/`: dialogs and shared parts.
