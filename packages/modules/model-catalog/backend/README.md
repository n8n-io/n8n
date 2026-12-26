# @n8n/backend-module-model-catalog

Downloads the model catalog and holds it in memory. The catalog is a published list of AI
model hosts and models, with prices, capabilities, context windows and lifecycle dates.

## Read the catalog

```ts
import { ModelCatalogService } from '@n8n/backend-module-model-catalog';
import { Container } from '@n8n/di';

const catalog = Container.get(ModelCatalogService);

catalog.getModel('openai', 'gpt-4o'); // ModelV1 | undefined
catalog.getCatalog(); // { catalog, revision, fetchedAt } | undefined
```

- Reads are synchronous. They never wait on the network.
- A read returns `undefined` before the first good fetch, when the catalog is turned off, or
  when the catalog does not know the host or model. Treat `undefined` as unknown, not as
  unsupported or free.
- A missing field in a model is also unknown. `false` is confirmed unsupported. A price of `0`
  is free.
- `getModel()` maps the host aliases `amazon-bedrock` to `aws-bedrock`, and `azure` and
  `azure-cognitive-services` to `azure-openai`. Model IDs must match exactly.
- The returned data is shared and read-only. Copy a value before you change it.

## Refresh

- On main, the module starts the first fetch when n8n starts. Startup does not wait for it.
- On workers and webhook processes, the first read starts the fetch, and that read returns
  `undefined`. A process that never reads downloads nothing.
- A read of a catalog that is older than about one hour starts a refresh in the background.
  An idle process makes no requests.
- The service first gets a small pointer. It downloads the catalog only when the pointer names
  a new revision.
- After a failure, the last good catalog stays in use. The next attempt waits 1 minute, then
  doubles up to 30 minutes.

## Turn the catalog on or off

The module is on by default. Set `N8N_DISABLED_MODULES=model-catalog` to turn it off. When it is
off, no process makes a request and every read returns `undefined`.

The agent model picker reads the catalog. When the catalog is off or not loaded, the picker shows
only the models that a credential lists.

The catalog URL is a constant: `https://model-catalog.n8n.io`.

## Development

```bash
pnpm test src/__tests__/<file>.test.ts --maxWorkers=1
```

Do not import from `packages/cli`. Export the public API from `src/index.ts`, and keep the module
entrypoint out of it.
