# Providers of the AI Gym

A provider simulates one product, for example Slack, in the memory of each tenant. An agent
test chat in n8n calls it instead of the real service. This file is the contract and the
checklist to add one.

> The package is delivered in steps (TRUST-1601). The first providers arrive after the
> conformance harness. Until then, the steps below that name them describe the target layout.

## Layout

Each provider has the same files in `src/providers/<id>/`:

| File | What it holds |
| --- | --- |
| `index.ts` | The `ProviderDefinition`: what n8n needs to route a call, without the code. |
| `service.ts` | The `ServiceDefinition` of each service, exported under its slug. It can use more files of the provider, for example Linear `mcp.ts` and `graphql.ts`. |
| `world.ts` | The seed of each tenant: IDs, names and seed records. Omit it when the provider has no seed (Google Sheets). |
| `conformance.ts` | The conformance cases: requests as the n8n node sends them. |
| `conformance-allowed.ts` | Known differences from the golden file, each with its reason. |
| `__tests__/golden.json` | The recorded replies of the reference implementation. Test data, not code. |
| `__tests__/` | `conformance.test.ts` and the unit tests of the provider. |

Then add the provider to `BUILT_IN_PROVIDERS` in `src/providers/registry.ts` and to
`PROVIDER_CONFORMANCE` in `src/conformance/providers.ts`.

| Provider | Services | What it serves |
| --- | --- | --- |
| `gmail` | `gmail` | Gmail calls of the Gmail node (part 1): send, read and list messages, labels, label changes, threads, OAuth2 refresh. |
| `slack` | `slack` | Web API calls of the Slack node: messages, channels, users. |
| `linear` | `linear` | The Linear MCP server (7 tools) and the GraphQL queries of the Linear node. |
| `google-sheets` | `google-sheets`, `google` | Sheets v4 and the Drive file calls of the Google Sheets node. |
| `google-calendar` | `google-calendar` | Calendar v3 of the Google Calendar node: the calendar list, calendars and events. Repeating events, free/busy and the token refresh answer 501 (part 2). |

Differences of `google-calendar` from Google that an agent can see:

- The primary calendar is in the time zone of the Gym (`timeZone` of `createAiGym`, UTC by
  default). n8n gives it the instance time zone, which its nodes send with each event. The zone is
  not in a saved tenant: a Gym in another zone writes the same moments with another offset.
- `nextSyncToken` holds the time of the last page only, not the query. A change to an earlier
  page while the client reads the next pages is not in the next list with that token.

## The contract (`src/core/provider.ts`)

```ts
export const jiraProvider: ProviderDefinition = {
	id: 'jira', // the folder name, unique
	title: 'Jira', // shown to users, for example "does not simulate Jira"
	version: 1, // raise it when a saved record or index changes shape
	services: [
		{
			slug: 'jira', // unique in the Gym; a tenant mints one token for it
			hosts: ['api.atlassian.com', '*.atlassian.net'],
			auth: { type: 'basic', username: 'gym@example.com' }, // how n8n sends the token
		},
	],
	storeNamespaces: ['jira'], // each store kind and index starts with `jira.`
	n8n: {
		nodeTypes: { 'n8n-nodes-base.jira': 'jira', 'n8n-nodes-base.jiraTool': 'jira' },
		credentialTypes: {
			jiraSoftwareCloudApi: {
				service: 'jira',
				urlFields: { domain: 'https://gym.atlassian.net' }, // the node builds its URL from it
			},
		},
	},
	async load() {
		const { jira } = await import('./service.js'); // loads on the first use only
		return { jira };
	},
};
```

- `n8n.nodeTypes` routes a node tool to the service. List the node and its `Tool` variant.
- `n8n.credentialTypes` names the credential types the service stands in for. Set
  `signingSecretField` when the trigger node checks a signature (for example `signatureSecret`
  of `slackApi`): the test chat fills that field with the secret of the tenant. Set `urlFields`
  when the node builds its URL from a credential field, for example the Jira site.
- `n8n.mcpServers` maps the URL of each MCP server of the product to the service that answers
  it, for example `{ 'https://mcp.linear.app/mcp': 'linear' }`. The host must be an exact host of
  that service. A test chat sends an agent MCP server on that host to the service, and blocks an
  MCP server on any other host.
- `auth` is the sign-in type of the service: a header with a prefix (bearer or header key),
  `basic` with a user name, or `query` with a parameter name. n8n signs each request in this way,
  and `context.ownsRequest(slug, request)` reads the token from the same place. The Gym checks
  `auth` when it starts: a missing field stops the Gym with an error that names the service.
  See [SIGN-IN-TYPES.md](./SIGN-IN-TYPES.md).
- `sharedHostDefault: true` makes a service answer a host that several services share, when the
  service of the node does not serve that host or is not in scope. Use it only when its token is
  valid for each API on that host.
- `version`: a Gym keeps the saved records of another version, or of a provider it does not
  have, as they are, and does not serve that provider in the tenant.

## The service (`src/core/service.ts`)

A `ServiceDefinition` holds no state. Each call gets a `ServiceContext` with the store of the
tenant.

- `handle(context, request)` returns `{ response, eventType, ok }` in one synchronous step. Do not
  `await` in it: two calls to one tenant must never interleave their writes.
- Write with `context.store.put(kind, key, record)`. It returns `false` when the tenant is full.
  Throw `CapacityExceededError` then, and the Gym answers 507.
- A route that the provider does not serve returns `notImplemented(title, detail)` (status 501).
  n8n blocks the call as "not simulated" and shows the detail. Never invent a reply.
- An error of the real service is a reply with the status and body of the real service.
- Keep an index with `context.store.index(name, create)` when a read must not scan all records.
  Name it `<namespace>.<name>`. The snapshot saves it, so it holds only plain values, `Map`,
  `Set` and `SortedKeys`.
- Bound each read by a page size and each write by a limit.

## Conformance (`src/conformance/`)

A provider must answer as the reference Gym (`@n8n/ai-gym`) answers. The conformance test
proves it with no reference Gym installed:

1. `conformance.ts` of the provider lists the cases: requests as the n8n node sends them, in
   order, on one tenant. A case can keep a value of its reply for a later case (`keep`) and mask
   paths that each Gym derives from its own counters (`mask`). `headersOf` reads the memo, which
   also holds the credential of each service as `credential.<slug>`.
2. `__tests__/golden.json` holds the replies of the reference Gym to the cases, in two modes: `plain` (a
   tenant as n8n opens it) and `seeded` (the reference tenant got its default world first), or
   only the modes in `PROVIDER_CONFORMANCE[<id>].modes` (Gmail: `seeded`).
3. `__tests__/conformance.test.ts` calls `describeConformance('<id>')`. It runs the cases on this
   Gym, flattens each reply to `path -> value` and compares each path with the golden file.
4. `conformance-allowed.ts` lists the differences that are accepted. Each entry names the calls,
   optionally a mode and a path pattern, and the reason. A difference that no entry accepts fails
   the test. An entry that accepts no difference fails the test too, so the list stays current.

The flattening masks values that change from run to run: timestamps, UUIDs, ISO times, tokens,
cursors and spreadsheet IDs. `MASKING_RULES` in `src/conformance/conformance.ts` lists them, and
each golden file repeats them in its header.

CI runs the harness on the fixture provider in `src/conformance/__tests__/fixture/`, which has
its own golden file and one allowed difference.

### Record a golden file

`scripts/record-golden.mjs` runs the cases of each entry in `PROVIDER_CONFORMANCE` on the
reference Gym and writes `src/providers/<id>/__tests__/golden.json`.

```sh
# Install the reference Gym in a folder outside the monorepo.
mkdir -p /tmp/ai-gym-reference
npm install --prefix /tmp/ai-gym-reference @n8n/ai-gym

# Build this package, record, then format the output.
pnpm --filter @n8n/ai-gym-ts build
cd packages/@n8n/ai-gym-ts
node scripts/record-golden.mjs --reference=/tmp/ai-gym-reference --provider=<id>
pnpm exec biome format --write src/providers
```

Omit `--provider` to record each provider. Review the diff of the golden file: a changed reply
of the reference Gym is a change of the contract.

## Checklist

1. Write `conformance.ts` with one case for each call the node makes, and add the provider to
   `PROVIDER_CONFORMANCE`.
2. Record the golden file (see [Record a golden file](#record-a-golden-file)).
3. Implement the services until the conformance test passes. Put each difference you keep in
   `conformance-allowed.ts` with its reason.
4. Seed what a node needs for its first call (a team, a channel).
5. Add unit tests for each route, each error and each limit.
6. Run `pnpm test`, `pnpm typecheck` and `pnpm lint` in this package. The registry test checks
   that `load()` returns each declared service with the same hosts, and that each saved record
   and index is in `storeNamespaces`.

In n8n nothing else changes: `N8N_AGENTS_SIMULATION_GYM_PROVIDERS` lists the provider IDs to
serve, and all built-in providers are on by default.
