# @n8n/backend-module-skills

Backend feature module for skills. The n8n runtime loads the module through the lazy import in
`packages/cli/src/modules/modules.manifest.ts`.

```bash
pnpm turbo typecheck --filter=@n8n/backend-module-skills
pnpm turbo lint --filter=@n8n/backend-module-skills
pnpm turbo test --filter=@n8n/backend-module-skills
```

Go through Turbo. It builds this package's workspace dependencies first.

Read `src/AGENTS.md` for the judgment rules of the module. The integration tests that need cli
(the REST test server, users, agents, credentials) are in `packages/cli/test/integration/skills`.
