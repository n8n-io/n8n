# AGENTS.md

`packages/cli/src/modules/skills` judgment rules. Module import boundaries are
enforced by `@n8n/code-health` (`skills-module-boundary`) and CLI lint configs;
public exports are checked by the export-list test in `__tests__/index.test.ts`
(`toEqual([...])`).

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
- **Boundary updates:** if you change a boundary rule, update
  `skills-module-boundary.rule.ts` and both CLI lint configs. Keep
  `ownership-transfer.manifest.json` in sync when adding owned entities.
- **Naming:** say "skills" / "skills module", never "skills hub" or "provider".
- **Tests:** extract complex decisions between repository reads into pure
  functions and test them with decision tables. Keep `toSkillToolRefusal`
  behavior consistent across tool refusal paths.
