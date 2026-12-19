# Instance MCP

The server exposes n8n operations to an authenticated client at `/mcp-server/http`.
For supported tasks, examples and known gaps, see [coverage](COVERAGE.md).
This is not an HTTP proxy. The client cannot select an arbitrary route or service method.

```mermaid
flowchart TD
    client["MCP client"] --> http["Stateless HTTP · SDK"]
    http --> auth["Verify instance key or OAuth token"]
    auth --> eligible["Current role, grants and feature availability"]
    eligible --> direct["Direct tools"]
    eligible --> search["Discover by domain, text or name"]
    search --> routed["Read · write · destructive · admin"]
    direct --> catalog["Catalog: verify name, risk and grant"]
    routed --> catalog
    registry["Operation definitions"] -.-> catalog
    registry -.-> consent["OAuth consent and key presets"]
    catalog --> public["Reviewed public actions · route metadata and DTOs"]
    catalog --> native["Domain actions · typed input and access checks"]
    public --> services["n8n services · resource permissions and policies"]
    native --> services
    services --> result["Bounded result or safe error"]
    result --> client
    http -.-> audit["Audit and telemetry · no arguments or results"]
```

## Access model

Enable instance MCP in Settings. Reconnect OAuth clients or issue a new instance key.
Old tokens do not gain new permissions. A new grant can cover all resources the user can
access, not only workflows or agents that had the legacy exposure flag.
The instance key is distinct from a public API key. The editor shows it only on issuance.
Rotation invalidates the previous instance key for that user.

The editor defaults to **Read only**. **Build** adds selected creation and editing permissions.
**Full access** includes eligible execution, deletion and administrative permissions. A key
rotation request with no preset requests the role-based grant. OAuth clients request individual
permissions such as `instance:workflow:list`. An empty scope list does not mean full access.

[Authentication](authentication.ts) checks each request. Public and editor-only permissions
stay separate. [Availability](availability.ts) narrows permissions for optional features.
Discovery is not a permission check on a specific record. The operation must check current
access to the actual target and respect the module, license and policy rules.
A tool's risk class controls dispatch and client hints. It does not prove that a person approved a change.

## Dispatch

[One factory](instance.ts) supplies the operation definitions for consent and dispatch.
[The catalog](catalog.ts) exposes frequent operations directly. For other tasks:

1. Call `discover_operations` with `{}` for domain counts, or with `{"query":"csv"}`.
2. Call it with `{"name":"export_data_table_csv"}` to get the input schema and tool name.
3. Use `read_operation` with `{"name":"export_data_table_csv","input":{"dataTableId":"..."}}`.

The catalog rejects the wrong risk tool. A name returned by discovery is not a capability token.
No caller identity or grant is cached between requests. For long workflow runs, keep the execution ID
and poll `get_execution`. If the server returns a short success receipt, read the resource before
trying another write.

## Measure MCP usage

A protocol tool is what the client calls. An operation is the job that n8n does.
For example, both `export_data_table_csv` and `list_data_table_columns` use `read_operation`.
The [usage queries](TELEMETRY.md) distinguish both jobs and count each call once.
They also compare the tools the server offered with the tools clients used.
The MCP server does not give clients access to product telemetry.

## Extend the catalog

- For a JSON public action, review the controller's dependencies, access checks, side effects and response DTO. Add a decision to the [manifest](public-actions/manifest.ts) or its [exclusion list](public-actions/__tests__/manifest.test.ts). Check the [module mapping](public-actions/controller-modules.ts). The adapter invokes the handler in process. It does not run the Express middleware chain. Do not opt in a route that depends on cookies, custom middleware or the HTTP response.
- Otherwise define a [typed operation](operation.ts) in its domain. Use a strict input schema. Resolve optional modules through their public entry points only after an availability check. Use existing services and explicit result projections. Do not expose credentials, private provider errors or raw request data.
- Check both grant denial and resource denial. Test successful writes against stored state. Test a disabled module and a read-only key. Include a large-result case for new collection operations.

## Verification

Use the Node version in the root `package.json`. From the repository root, build dependencies and the CLI, then run:

```sh
pnpm --filter n8n test src/modules/mcp/ --maxWorkers=1
N8N_USER_FOLDER=$(mktemp -d) pnpm --filter n8n test:integration src/modules/mcp/ --maxWorkers=1
node .agents/skills/context-mcp-qa/scripts/smoke.mjs
node .agents/skills/context-mcp-qa/scripts/lifecycle.mjs
```

The scripts start disposable instances. The workflow evaluation gate measures a subset of authoring tasks. It does not measure editor coverage, feature licensing or all authorization paths.
