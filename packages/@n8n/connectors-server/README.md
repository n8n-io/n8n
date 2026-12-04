# n8n Connectors (POC)

n8n Connectors gives AI agents access to SaaS APIs through MCP. It loads
integration manifests from registry endpoints, stores connections (encrypted),
and gives each user one MCP endpoint. You add the endpoint to an agent once.
The agent then finds tools, asks you to connect services through a link, and
runs the tools.

The plan for this POC is in the `n8n-connectors-poc.md` plan document.

## Packages

| Package | Contents |
|---|---|
| `@n8n/connectors-manifest` | Manifest schema, registry protocol, overlay merge, templates, REST API types |
| `@n8n/connectors-registry` | The default n8n registry (GitHub) and the example GHE overlay registry |
| `@n8n/connectors-server` | This package: REST API, MCP endpoint, executor, SQLite store |
| `@n8n/connectors-ui` | The UI |

## Run

```bash
pnpm --filter @n8n/connectors-server... build   # builds the server and its dependencies
pnpm --filter @n8n/connectors-ui build          # optional: the server serves the UI when it is built
pnpm --filter @n8n/connectors-server start
```

Open http://localhost:5680 and create the owner account.

To serve the example private registry, run
`pnpm --filter @n8n/connectors-registry serve:overlay` and add
`http://localhost:5690` as a registry with a priority above 0.

## Configuration

| Variable | Default | Description |
|---|---|---|
| `CONNECTORS_PORT` | `5680` | HTTP port |
| `CONNECTORS_PUBLIC_URL` | `http://localhost:<port>` | URL that users, agents and n8n use to reach the server |
| `CONNECTORS_DATA_DIR` | `~/.n8n-connectors` | Directory of the SQLite database and the generated encryption key |
| `CONNECTORS_ENCRYPTION_KEY` | generated | Key that encrypts connection secrets at rest |
| `CONNECTORS_UI_DIR` | `../connectors-ui/dist` | Directory of the built UI |
| `CONNECTORS_REQUEST_TIMEOUT_MS` | `30000` | Timeout of outgoing requests |
| `CONNECTORS_MAX_RESPONSE_BYTES` | `5242880` | Size limit of outgoing response bodies |

## Endpoints

- `/api/*`: REST API for the UI. The types are in `@n8n/connectors-manifest` (`api-types.ts`).
- `/mcp`: the personal MCP endpoint (Streamable HTTP, stateless). Agents sign
  in with OAuth, or send `Authorization: Bearer <personal access token>`. The
  endpoint has four tools:
  - `search_tools`: search the tools of the whole catalog (`scope: "all"`) or of
    the connected services only (`scope: "connected"`).
  - `connect`: get a single-use link where the user connects a service.
  - `call_tool`: run a tool. It uses the active connection of the service.
    A service has at most one active connection. When the user turns off
    all connections of a service, its tools do not run and the agent gets no
    connect link.
  - `list_connections`: the connected services.
- `/.well-known/*`, `/register`, `/authorize`, `/token`, `/revoke`: the OAuth
  authorization server for agents (MCP authorization spec, with dynamic client
  registration and PKCE). The user approves an agent on `/oauth/approve`.
- `/connect/:code`: the page where the user connects a service for an agent.
- `/registry/n8n/*`: the built-in n8n registry. n8n reads it to generate nodes.

## Security notes

- Connection secrets are encrypted with AES-256-GCM. The API never returns them.
- Every outgoing request must go to a host in the manifest's `allowedHosts`.
  A connection can override the API URL only with an allowed host.
- Session tokens, OAuth codes and tokens, personal access tokens and connect
  links are stored as SHA-256 hashes. OAuth refresh tokens rotate on every use.
- Secrets never go through the agent: `connect` returns a link to a page in
  n8n Connectors. A connect link works once, for the user who owns it, and
  expires after 15 minutes.
- The OAuth issuer must use HTTPS, except on `localhost` and `127.0.0.1`.
- The tool-call log stores no arguments and no responses.
