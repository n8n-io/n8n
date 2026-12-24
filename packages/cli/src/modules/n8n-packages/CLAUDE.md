# n8n-packages module — Agent Guidelines

This module powers package **import/export** (`.n8np`). The feature is
**public-API-first; the CLI wraps the API.** A single import/export option
therefore lives in up to four layers across three packages.

## ⚠️ Propagate new properties through every layer

**When you add, rename, or remove a property on the import or export request,
carry it through all four layers below.** A property that stops at the module
is invisible to public-API and CLI users — and an out-of-date OpenAPI spec or
CLI flag is a silent bug, not a compile error.

One exception: a policy that only promotions needs can stop at
`ImportSelectionRequest`, for example `dataTableSchemaConflictPolicy` and
`tagConflictPolicy`. The public selection import keeps the fixed default.
When the full directory import (`importPackageFromDirectory`) needs it too,
declare it on an internal type such as `PromotionLayoutProperties`, never
on `ImportRequest`.

```mermaid
flowchart LR
  M["1. Module<br/>(this package)"] --> D["2. DTO<br/>@n8n/api-types"]
  D --> A["3. Public API<br/>controller"]
  A --> C["4. CLI<br/>@n8n/cli"]
```

### Importer rules
- Importers **plan and decide**; they must never touch a repository directly. All persistence and
  lookups go through a **service**.
- Prefer an **existing** domain service from the main n8n codebase (`FolderService`, `ProjectService`,
  `WorkflowService`, …). When the importer needs a capability the service lacks — reusing a source id,
  or a fetch-by-ids for matching — **extend that existing service with a general method** rather than
  reaching for the repository or spinning up an import-only service. Canonical examples:
  `ProjectService.createTeamProject(data, overrides)` (preset id + description) and
  `FolderService.createFolder(dto, projectId, id?)` / `FolderService.getFoldersByIds(ids)`.
- `N8nPackagesService.importPackage` is a thin **dispatcher**: it builds the reader, reads the manifest,
  and delegates to a per-package-shape importer. Shapes mirror export's mutual exclusivity — a **project
  package** (projects defined by the package) → `ProjectPackageImporter`, or a **loose package**
  (workflows, Agents, or selected Skills) → `WorkflowPackageImporter`.
- `WorkflowPackageImporter` resolves the target scope from the request, then delegates the plan/gate/apply
  work to `ImportOrchestrator` (brings folders + workflows + credential deps into one project scope).
  `ProjectPackageImporter` creates the project shells, then reuses `ImportOrchestrator` per project to
  bring each one's own folders + workflows + credential deps into scope. Don't split folder vs workflow:
  they share target resolution, credential resolution, and publishing.
- A loose package that contains only selected Skills requires the `skill:import` API-key scope
  and the scopes for its planned actions. Instance Skills
  need no target project. Project Skills use the requested project or the caller's personal project.

### Plan and write are separate steps
- `ProjectPackageImporter.import` is `planImport` + throw on issues + `applyPlan`. `planImport`
  writes no data. It returns every issue that blocks the import, and `applyPlan` writes a plan
  without issues. `N8nPackagesService.planPackage`, `planPackageSelection` and
  `applyPackagePlan` expose the two steps to promotions, which previews an Apply with the
  same plan that the Apply writes.
- `mode: 'check'` makes the policy gates call `evaluate*`, so a preview writes no audit event.
  A policy check that cannot run becomes the issue `policy-check-failed`. A column id of another
  data table becomes an issue too. `mode: 'enforce'` keeps the import's errors as they are.
- A refused project (project permission, an id of a personal project) is an issue in both
  modes, so Apply returns it as a blocker. `import` throws the same error for it as before.
- A new gate returns issues. Throw only for API-key scopes and malformed packages. Older
  checks still throw in both modes: the licence checks and `assertCanPublish`.
- Project, folder, data table and removal gates read the plan, not the package. A project,
  folder or data table that the import keeps as it is needs no scope, and an `overwrite` that
  removes nothing needs no delete scope. `WorkflowPackageImporter.findImportLocation` still
  checks the user's project role for the folder scopes before the plan (see LIGO-1439).
- The folder and workflow plans check the project role for each create and update
  (`folder-write-forbidden`, `workflow-write-forbidden`). `WorkflowCreationService` checks
  `workflow:create` and `WorkflowService` checks `workflow:update` again only when they write,
  after the earlier writes ran. `FolderService` takes no user and does not check them, so keep
  the folder plan check. A project that the import creates needs no check,
  because its creator becomes project admin.

### Adding an IMPORT property

1. **Module** (here)
   - `n8n-packages.types.ts` — add the field to `ImportPackageRequest`
     (or `ImportWorkflowProperties` / `ImportCredentialProperties`). For a new
     enum, add a `XxxPolicy` / `XxxMode` const **and** its derived type
     (follow `WorkflowIdPolicy`). New single-value modes are RFC seams — keep
     the function-table convention (`import-conflict-policy.ts` etc.), don't
     add handler classes for pure logic.
   - Implement the behaviour (e.g. `entities/workflow/workflow-importer.ts`)
     and thread it through `n8n-packages.service.ts` `importPackage`.
2. **DTO** — `@n8n/api-types/src/dto/packages/import-package-request.dto.ts`
   - Add the field to `ImportPackageRequestDto` (zod), **and** add its name to
     `IMPORT_PACKAGE_REQUEST_FORM_FIELDS` (multipart text fields).
   - Update `__tests__/import-package-request.dto.test.ts`.
3. **Public API** — `packages/cli/src/public-api/v1/controllers/n8n-packages.public.controller.ts`
   - `importPackage` passes the request fields into the service.
   - The multipart request schema comes from `ImportPackageRequestDto` (step 2),
     so do not edit a YAML file. Run `pnpm build` to regenerate the spec.
4. **CLI** — `packages/@n8n/cli/`
   - `src/client.ts` — add to `ImportPackageFields`.
   - `src/commands/package/import.ts` — add a `Flags.string({...})` (with a
     kebab-case alias) and pass it into `client.importPackage(...)`.
   - `docs/commands/package.md` + the `README.md` flag table.

### Adding an EXPORT property

1. **Module** — `n8n-packages.types.ts` `ExportPackageRequest`; implement in
   `n8n-packages.service.ts` `exportPackage` (+ `io/` writer or
   `entities/*/` exporter as needed).
2. **DTO** — `@n8n/api-types/src/dto/packages/export-package-request.dto.ts`
   (`ExportPackageRequestDto`, zod). Add the field's OpenAPI wording to
   `export-package-request.openapi.ts`.
3. **Public API** — `packages/cli/src/public-api/v1/controllers/n8n-packages.public.controller.ts`
   `exportPackage` reads from `body`. The request schema comes from
   `ExportPackageRequestDto`, so do not edit a YAML file.
4. **CLI** — `src/client.ts` `exportPackage(...)`,
   `src/commands/package/export.ts` flag, and the docs/README.

## Reference: the `idPolicy` change

The in-tree addition of `idPolicy` is the canonical example — it landed
in the module types + importer, the DTO (+ form-fields list), the handler, and
the CLI. Grep `idPolicy` to see every site a new import knob must touch.

### Skill snapshot planning (format 1)

`SkillSnapshotPlanner.plan` takes scoped local IDs from package matching. Reuse copy IDs.
Explicit current choices override policy. Keeping current content imports only snapshots required
by Agent pins. It can also append a preservation copy to keep the destination content current.
Copies are unsynced. Apply items in plan order. Call `recheck` in the apply transaction before
writes; it locks all existing Skills, including reused Skills. Writers still recheck each Skill.
The caller locks Agents and checks Agent and API-key access.
`PackageSkillSnapshots` connects this plan to archive and project imports. It locks existing Agents
in ID order, rechecks the plan, and writes the Skill batch in one transaction. It resolves
source pins to local UUIDs before commit. Pass the returned Agent refs to
`ImportOrchestrator.apply`. The Skill apply step does not change the preview plan.
A later Agent failure reports committed Skill results. Refresh consumers only after commit. Reused snapshots require read access but no write.
Only format 1 is supported. Reject other formats before any writes.
Results include local version mappings, all added UUIDs, the preservation UUID, the current UUID,
and the independent-copy policy. Successful Agent results include their committed draft refs.
All exports use format 1. Select Agent definitions before collecting Skill versions.
Pins include their exact saved content. Direct selections and followers include current content.
Export identities use `originVersionId ?? id`. Synced Skills
use saved content without source access. Workflow mentions in Skill snapshots keep their source IDs.

Each Skill uses two files in the same target directory. Git does not need a
committed manifest to read the pair. The files have one package entry.

- `skill.json` contains `snapshots`. Each snapshot keeps its `versionId` with its `skill`
  (name, description, instructions and supporting files) and `frontmatter`. Agent pins
  refer to these UUIDs, not to array positions.
- `skill-metadata.json` contains `id` and the optional `currentVersionId`.
  The directory determines the scope.
  A current UUID must identify a snapshot in the content file. A pins-only export can
  omit the current UUID. Preview and import validate both files before planning writes.

With `includeSkillAvailability`, the metadata file also carries `availableToAssistant` and
`availableToMCP`. Import sets them when it uses the package content: a kept destination keeps its
switches, and `fail` blocks a switch change. A switch change alone is an update without a new
version.

`N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS` (`agent-skill-promotions-flag.ts`) gates pins and
`includeSkillAvailability`. Without it, the export drops pins, as before: each Agent follows the
latest version. The export also rejects
`includeSkillAvailability`, and the import rejects Skill files with the switches. Until the flag
goes away, the CLI flag stays hidden, and the public docs describe the export without the flag.
