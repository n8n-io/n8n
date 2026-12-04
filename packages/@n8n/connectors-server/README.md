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
| `@n8n/connectors-registry` | The default n8n registry (GitHub with API actions, Linear with its MCP server and OAuth) and the example GHE overlay registry |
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
- `/oauth/upstream/callback`: where a service sends the browser back after the
  user signs in to it. See "Services with OAuth" below.
- `/registry/n8n/*`: the built-in n8n registry. n8n reads it to generate nodes.

## Services with OAuth

An auth method of type `mcpOAuth` connects a service whose MCP server uses
OAuth, for example Linear. The user signs in to the service in the browser:

1. The UI calls `POST /api/upstream-oauth/start`. n8n Connectors finds the
   authorization server of the MCP server, registers itself as an OAuth client
   (dynamic client registration, once for each MCP server), and returns the
   sign-in URL with PKCE.
2. The service sends the browser to `/oauth/upstream/callback`. n8n Connectors
   gets the tokens, creates the connection and returns to the page that started
   the sign-in.
3. Tool calls send the access token to the MCP server. The MCP SDK refreshes it
   when the server returns 401. When the refresh fails, the agent gets a new
   connect link.

The redirect URI is `<CONNECTORS_PUBLIC_URL>/oauth/upstream/callback`.

An integration with only an MCP server has no actions, so its tools are known
only after a user connects it. Until then, `search_tools` returns the service
under `services`. After the first connection, n8n Connectors caches the tool
list for all users. n8n generates no node and no credential type for these
integrations.

## n8n instances

n8n Connectors imports credentials from n8n through the n8n public API. To add
an instance, the user enters its URL. n8n Connectors uses the same OAuth flow as
for services: n8n's public API is an OAuth protected resource. The user signs in
to n8n, sees n8n's consent page, and allows two scopes: `credential:list` and
`credential:export`. n8n needs no setup for this. "Reconnect" signs in again
when the access expires or is revoked.

An n8n API key with the same two scopes still works, under "Use an API key
instead".

The UI connects an instance inside "Import from n8n", on the Connections page and
on a connect page. After the user allows access, n8n returns the browser to the
same place, and the UI shows the credentials of that instance. When the access
to n8n expired, the server answers 409, not 401, so the UI offers "Reconnect"
and keeps the n8n Connectors session.

The user still chooses which credentials to import. The export endpoint checks
that the user can edit each credential, and encrypts each one for a key pair
that exists only for that request.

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
- Upstream OAuth tokens are encrypted like other connection secrets. An OAuth
  sign-in works once, for the user who started it, and expires after 10 minutes.
- The tool-call log stores no arguments and no responses.
