# AGENTS.md

`@n8n/backend-module-skills` judgment rules. The package does not import cli.
Public exports are checked by the export-list test in `__tests__/index.test.ts`
(`toEqual([...])`). `./testing` is for tests only; the cli lint configs block
it in production code.

- **Runtime gates:** enforce `SkillsGate` on every REST, MCP, Assistant, and
  Skill Sync entry point before validation or source access. Use `SkillSyncGate`
  for Skill Sync source operations (it requires both `SkillsGate` and the admin
  Skill Sync switch to be on), except
  `POST /skill-sources/skills/:skillId/stop-syncing` (which checks only
  `SkillsGate` so editors can unlock a synced skill while Skill Sync is off).
- **Architecture:** split services by capability, never by caller. Add a
  contract only when implementations vary or a caller cannot import the other
  side; keep single implementations concrete.
- **Layering:** controllers do not call repositories directly; repositories do
  not import services; `utils/` and `errors/` stay free of DI/I/O.
- **DI:** inject `SkillUsageProxy` instead of unbound abstract `SkillUsage`.
- **Policy:** never add an MCP source action that installs a skill with a
  warning or accepts an update — those require human review in the Skills UI.
- **Boundary updates:** keep `ownership-transfer.manifest.json` in cli in sync
  when adding owned entities. Integration tests that need the REST test
  server, agents or credentials go in `packages/cli/test/integration/skills`.
- **Naming:** say "skills" / "skills module", never "skills hub" or "provider".
- **Tests:** extract complex decisions between repository reads into pure
  functions and test them with decision tables. Keep `toSkillToolRefusal`
  behavior consistent across tool refusal paths.
