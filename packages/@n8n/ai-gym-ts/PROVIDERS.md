# Providers of the AI Gym

A provider simulates one product, for example Slack, in the memory of each tenant. An agent
test chat in n8n calls it instead of the real service. This file is the contract and the
checklist to add one.

> The package is delivered in steps (TRUST-1601). The request handling and the service
> helpers (`notImplemented`, `SortedKeys`, the 507 reply for `CapacityExceededError`) arrive
> with the second part of the core. The conformance harness in `src/conformance/` and the
> first providers arrive after the core. Until then, the steps below that name them
> describe the target layout.

## Layout

Each provider has the same files in `src/providers/<id>/`:

| File | What it holds |
| --- | --- |
| `index.ts` | The `ProviderDefinition`: what n8n needs to route a call, without the code. |
| `service.ts` | The `ServiceDefinition` of each service, exported under its slug. It can use more files of the provider, for example Linear `mcp.ts` and `graphql.ts`. |
| `world.ts` | The seed of each tenant: IDs, names and seed records. Omit it when the provider has no seed (Google Sheets). |
| `conformance.ts` | The conformance cases: requests as the n8n node sends them. |
| `conformance-allowed.ts` | Known differences from the golden file, each with its reason. |
| `golden.json` | The recorded replies of the reference implementation. Data, not code. |
| `__tests__/` | `conformance.test.ts` and the unit tests of the provider. |

Then add the provider to `BUILT_IN_PROVIDERS` in `src/providers/registry.ts` and to
`PROVIDER_CONFORMANCE` in `src/conformance/providers.ts`.

| Provider | Services | What it serves |
| --- | --- | --- |
| `slack` | `slack` | Web API calls of the Slack node: messages, channels, users. |
| `linear` | `linear` | The Linear MCP server (7 tools) and the GraphQL queries of the Linear node. |
| `google-sheets` | `google-sheets`, `google` | Sheets v4 and the Drive file calls of the Google Sheets node. |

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
			auth: { header: 'authorization', prefix: 'Bearer ' }, // how n8n sends the token
		},
	],
	storeNamespaces: ['jira'], // each store kind and index starts with `jira.`
	n8n: {
		nodeTypes: { 'n8n-nodes-base.jira': 'jira', 'n8n-nodes-base.jiraTool': 'jira' },
		credentialTypes: { jiraSoftwareCloudApi: { service: 'jira' } },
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
  of `slackApi`): the test chat fills that field with the secret of the tenant.
- `sharedHostDefault: true` makes a service answer a host that several services share, whatever
  the node. Use it only when its token is valid for each API on that host.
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

## Checklist

1. Record the golden file with the masking rules of `src/conformance/conformance.ts`
   (`packages/cli/scripts/ai-gym-record-golden.mjs` records it from the Zig Gym).
2. Write `conformance.ts` with one case for each recorded call, in the same order.
3. Implement the services until the conformance test passes. Put each difference you keep in
   `conformance-allowed.ts` with its reason.
4. Seed what a node needs for its first call (a team, a channel).
5. Add unit tests for each route, each error and each limit.
6. Run `pnpm test`, `pnpm typecheck` and `pnpm lint` in this package. The registry test checks
   that `load()` returns each declared service with the same hosts, and that each saved record
   and index is in `storeNamespaces`.

In n8n nothing else changes: `N8N_AGENTS_SIMULATION_GYM_PROVIDERS` lists the provider IDs to
serve, and all built-in providers are on by default.
