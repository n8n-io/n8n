# Security Center and Node Soft Exclude

| Field | Value |
| --- | --- |
| Type | Tech Design |
| State | Draft |
| Main author | _TBD_ |
| Feedback deadline | _TBD_ |

### Stakeholders

- **Security team.** They decide which nodes and settings are risky, and they
  own the text of each security item.
- **Nodes team.** They own the node catalog and the nodes that rules disable.
- **Backend core (startup and node loading).** They own the new soft exclude
  service, `LoadNodesAndCredentials`, `NodeTypes` and the startup sequence.
- **Scaling / multi-main owners.** Startup rules must run once across all
  mains, and workers must apply the same node set.
- **Frontend / settings owners.** The Security Center is a new settings page,
  and it shares parts with the migration report.
- **Docs.** The Security Center and the disabled nodes need user documentation.
- **Support and Success.** Self-hosted users will ask why a node is disabled.

## Input Requested

1. Is the "run each startup rule once, decide forever" rule correct? A workflow
   can arrive after the run with a disabled node, for example through import,
   source control pull or `n8n import:workflow` into a new, empty instance.
   That node then shows as unknown and the workflow fails on activation.
2. The Security Center has no action to enable a node again. Is this
   acceptable, or do owners need another way, for example an env var?
3. Which workflows count as "using" a node: archived ones, old history versions,
   or only the draft and the published version?
4. Do we prefer startup rules, or one DB migration for each disabled node (see
   [Alternatives](#alternatives-considered))?
5. For a rule that targets one node version, such as
   `n8n-nodes-base.git@1.1`: do we reject a rule that names the default (latest)
   version of a node?
6. Should the Security Center later replace the Security Audit (`n8n audit`)?
7. Should `N8N_DEPRECATED_NODES_BLOCK=false` also turn off the block that soft
   exclude applies, or does soft exclude always block?
8. Do you agree with the split into two parts: a soft exclude service that only
   applies node entries, and the Security Center that decides and stores them?

## Summary

We want one place where an instance owner sees the security risks of their
instance, and a safe way to disable risky nodes before we remove them in a major
version. We propose two separate parts:

- **Node soft exclude** is a core mechanism. It takes a list of entries ("this
  node or node version is excluded" or "is blocked") from registered sources
  and applies them to the node loaders, on every instance type, without a
  restart. It knows nothing about rules, findings or UI.
- **Security Center** is a settings page and a rule system, built like the
  migration report. Its rules run a workflow scan, make decisions and store
  them. It is the data source for soft exclude, and the place where the owner
  sees and changes the decisions.

The rules that run at startup are listed in one explicit array. This RFC
implements only these startup rules. Rules that run in the background after
startup can get their own array later. A startup rule runs once in the life of
the instance, early in startup, before the node types are available. The first rule
disables the Git node when no workflow uses it. When a workflow uses it, the Git
node stays, but users cannot add or change it, and the Security Center shows:
"Git node is risky and may be used to fetch and run any arbitrary code in the
host system. It will be disabled in the next major release, consider disabling
it today."

## Context & Motivation

- Some official nodes let a workflow run arbitrary code on the host. The Git
  node is one example: it can clone a repository with hooks and run commands.
- Today we can remove a risky node only with a hard breaking change: delete it
  in a major version, or add it to the default `NODES_EXCLUDE`. Both break every
  instance that has a workflow with that node.
- Most instances do not use such nodes. For them, we can disable the node now
  and break nothing.
- Owners have no UI that lists security risks. The Security Audit
  (`SecurityAuditService`, `n8n audit`, `POST /api/v1/audit`) reports risky
  nodes, but only through the CLI and the public API. Its nodes reporter already
  says that official risky nodes "may be used to fetch and run any arbitrary code
  in the host system".
- The breaking-changes module already has what we need for a page like this:
  decorator-registered rules, a fast workflow scan (keyset paging of 100 rows,
  only the fields it needs), stored findings, and a settings page
  (`features/settings/migrationReport`).
- n8n can freeze deprecated nodes already (`deprecated: true` on a node
  description, `N8N_DEPRECATED_NODES_BLOCK`), but it cannot exclude one node
  version, or exclude a node at runtime without a restart.

## Proposal

### Overview

```mermaid
flowchart LR
    subgraph SC[Security Center module]
        R[Security rules] -->|one shared scan| DB[(security_rule_state)]
        DB --> API[Security Center API]
        API --> UI[Security Center page, item view, banners]
        UI -->|Fix| API
        API -->|writes decision| DB
        DB --> SRC[SecurityCenterSoftExcludeSource]
    end
    subgraph SE[Node soft exclude - core]
        SRC -->|entries| S[NodeSoftExcludeService]
        S -->|exclude, remove version, block| L[LoadNodesAndCredentials and NodeTypes]
        S -->|reload-soft-excluded-nodes| W[workers and other mains]
    end
    API -->|refresh| S
```

The boundary between the parts is one interface: a **soft exclude source**.

- The Security Center does not touch the loaders. When its decisions change, it
  calls `NodeSoftExcludeService.refresh()`.
- Soft exclude does not read the Security Center tables. It asks each registered
  source for its entries.

This keeps each part testable alone. A later source (for example, a policy that
an admin sets) can feed soft exclude without a change to the mechanism.

## Part 1: Node soft exclude

### The service

`NodeSoftExcludeService` lives in `packages/cli/src`, next to
`LoadNodesAndCredentials`. It is not a module: `NodeTypes` depends on it, and it
must run on every instance type.

```ts
type SoftExcludeMode = 'excluded' | 'blocked';

interface SoftExcludeEntry {
	nodeType: string;
	/** Omit to target all versions of the node. */
	version?: number;
	mode: SoftExcludeMode;
	/** Shown in errors and in the editor. Soft exclude does not know where it points. */
	reason: { message: string; link?: string };
}

interface NodeSoftExcludeSource {
	id: string;
	/** Reads the current entries, for example from the database. */
	load(): Promise<SoftExcludeEntry[]>;
}

class NodeSoftExcludeService {
	registerSource(source: NodeSoftExcludeSource): void;
	/** Loads all sources, applies the result here, and tells the other instances. */
	refresh(): Promise<void>;
	/** Loads all sources and applies the result here only. Used on startup and by the pub/sub handler. */
	reload(): Promise<void>;
}
```

- **Merge.** If two entries target the same node, `excluded` wins over
  `blocked`. A whole-node entry wins over a version entry.
- **`NODES_EXCLUDE` still wins.** A node in `NODES_EXCLUDE` stays excluded.
  Soft exclude never adds a node back.
- **`OVERRIDE_SOFT_EXCLUDE` overrides soft exclude.** It is a JSON array of
  node types, in `NodesConfig`. A node that the admin lists there stays
  available as normal. Unlike `NODES_INCLUDE`, it does not limit which other
  nodes load. The service drops every entry for that node type, whole-node or
  version, `excluded` or `blocked`, and logs the node types that it keeps. Its generated tool variants follow the base node.
  The Security Center marks the item **Allowed by OVERRIDE_SOFT_EXCLUDE**, with a
  note on the item view. The item offers no Fix and shows no banner, and the
  tab count leaves it out. A rule that has not run yet stays **Pending**.
- **No storage.** The service keeps the merged entries in memory only. The
  sources own the data.
- **Failure.** If a source throws, the service logs the error and keeps the
  entries of that source from the last successful load. On the first load it
  uses no entries for that source.

### Excluding a whole node

Whole-node `excluded` entries go into the same path as `NODES_EXCLUDE`. The
service adds them to `excludeNodes` and calls `postProcessLoaders()`. They are
left out of `types.nodes`, `known.nodes`, the `supportedNodes` of credentials,
generated `…Tool` variants, and the frontend settings.

### Excluding one node version

`NODES_EXCLUDE` works on node type names only, so it cannot remove one version.
Two places must change, because a node version exists both as a description
and as executable code:

1. **Descriptions (what the editor and APIs see).** `types.nodes` holds node
   descriptions. A `VersionedNodeType` has one description for each version
   class. A single class can also cover several versions with one description
   (`version: [1, 1.1, 1.2]`). In `postProcessLoaders()`, for each description
   of the node:
   - if `version` is a number equal to the excluded version, remove the
     description;
   - if `version` is an array, remove the excluded version from the array. If
     the array is then empty, remove the description.

   The node panel, the node-types API, Instance AI and MCP all read from
   `types.nodes`, so they stop showing the version.
2. **Execution (what the engine runs).** Nodes are lazy-loaded:
   `DirectoryLoader.getNode()` loads the class on the first request, after
   startup. So we cannot remove the version from the class once at startup.
   Instead, `NodeTypes.getByNameAndVersion()` and `getWithSourcePath()` ask the
   service and throw `NodeVersionNotFoundError`, the same error
   `VersionedNodeType.getNodeType()` throws for an unknown version. This one
   check covers both `VersionedNodeType` and array-version classes. It also
   covers generated `…Tool` variants, which resolve through the base node.

`known.nodes` and the credential `supportedNodes` stay the same, because the
node still exists in other versions.

The default version must stay available. `VersionedNodeType` uses
`defaultVersion` (or the latest version) for new nodes. If an entry names that
version, new nodes would use a version that does not run. The service ignores
such an entry and logs a warning (open question 5).

### Blocking a node

A `blocked` node stays, but it must not spread. Users must not add it to new
workflows, change it, or copy it into other workflows. n8n already has this
behavior for deprecated nodes, behind `N8N_DEPRECATED_NODES_BLOCK`. We reuse it.

**How the existing logic works.** A node description (or the description of one
version) with `deprecated: true` is frozen:

- **Backend.** `DeprecatedNodesValidationService` refuses a save or import
  that adds a deprecated node or changes one (`validateOnCreate`,
  `validateOnUpdate`). A change of position only, and removing the node, are
  allowed. Workflow save, source control import, and Chat Hub use it. Saved
  workflows that contain the node keep running.
- **Editor.** `nodeTypesStore.isNodeDeprecated()` freezes the node: the NDV,
  rename, enable/disable, duplicate and cut are blocked, and the context menu
  disables these actions.

**What soft exclude does.** For a `blocked` entry, the service marks the
description `deprecated: true` and `hidden: true`, at runtime, in two places:

1. In `postProcessLoaders()`, on the descriptions in `types.nodes`. The editor
   and the node creator read these, so the node is frozen and hidden from the
   node panel. For a version entry, only that version's description.
2. In `NodeTypes.getByNameAndVersion()`, on the description of the loaded
   class. `DeprecatedNodesValidationService` reads the description from there,
   not from `types.nodes`. This is the same place as the version check above.

The validation error uses the entry's `reason`, so it can point to the page that
explains the block. For the Security Center, that is the rule's item.

**Copy and paste.** Today the editor allows copying a deprecated node, and
pasting is not blocked in the editor. The backend refuses the workflow only on
save, because the pasted node counts as added. To block pasting, add an
`isNodeDeprecated` check to the paste path (`importWorkflowData` in
`useCanvasOperations`), as `duplicateNodes` already has. This also improves
the existing deprecated nodes.

**`N8N_DEPRECATED_NODES_BLOCK=false`.** This turns off the backend check for
deprecated nodes, for example to import old backups. We propose that soft
exclude blocks also when it is `false` (open question 7).

### Refreshing workers and other mains

Workers and webhook processes start independently of mains. Nothing makes
them wait for a main. Also, a source can change its entries while the instance
runs, for example when an owner uses the Security Center.

- `refresh()` applies the entries locally and publishes a new pub/sub command,
  `reload-soft-excluded-nodes`, with no payload.
- Workers, webhook processes and the other mains handle it with
  `@OnPubSubEvent('reload-soft-excluded-nodes')`, which calls `reload()`.
- Community package install already uses this pattern
  (`@OnPubSubEvent('community-package-install')`). So a call of
  `postProcessLoaders()` on a running worker is an existing, proven path.
- A worker calls `reload()` only **after** it subscribes to pub/sub. Then a
  command that a main publishes during worker startup cannot get lost. The
  worker startup already calls `initOrchestration()` (subscribe) before its final
  `postProcessLoaders()`, so the load goes just before that call.
- Pub/sub exists only in queue mode and multi-main mode. Regular mode has one
  process, so it needs no refresh.

### Other places to check

- Check that Instance AI does not load excluded nodes and node versions.

## Part 2: Security Center

### Security rules

Each rule is a DI service. One explicit array, `startupRules` in
`rules/index.ts`, lists the rules that run once at startup. This follows the
`nodeMigrations` array of the migration report. To add a rule, add its class to
the array. The module gives the array to the rule registry, which resolves each
class through DI. The module is `packages/cli/src/modules/security-center`.

```ts
// rules/index.ts
export const startupRules: Array<Constructable<ISecurityStartupRule>> = [GitNodeRule];

interface SecurityRuleMetadata {
	id: string; // stable; a changed rule gets a new id
	title: string;
	description: string; // the text the Security Center shows
	severity: 'critical' | 'high' | 'medium' | 'low';
	/** Default `workflow`. An `instance` rule checks the instance and gets no workflow from the scan. */
	scope?: 'workflow' | 'instance';
	documentationUrl?: string;
	/** Also show `description` as an instance banner until an admin closes it. */
	showBanner?: boolean;
}

interface ISecurityStartupRule {
	getMetadata(): SecurityRuleMetadata;
	/**
	 * Node types this rule looks for. The runner uses them for the SQL prefilter.
	 * `undefined` means the rule must see every workflow.
	 */
	readonly prefilterNodeTypes?: string[];
	/** Called once before the shared scan. Clears the state of an earlier run. */
	reset(): void;
	/** Called for each scanned workflow version during the shared scan. */
	inspectWorkflow(workflow: ScannedWorkflow, nodesGroupedByType: Map<string, INode[]>): void;
	/** Called once after the shared scan. Returns the decision to store. */
	produceResult(): Promise<SecurityRuleResult>;
}
```

- This RFC implements only rules that run once at startup. Later rules that
  run in the background after startup (for example, the Security Audit
  reporters) get their own array.
- Rules do not read workflows themselves. The runner owns one shared scan and
  gives each workflow to every rule that has not run yet. This follows the
  breaking-changes batch rules (`reset`, `collectWorkflowData`,
  `produceReport`). See [The scan](#the-scan).
- Rules do not touch the node loaders. They only produce decisions.
- The first concrete rule kind is a **node rule**. It names a node type, or one
  version of a node type (`n8n-nodes-base.git@1.1`). A reusable base class
  implements `inspectWorkflow` (find the node in the grouped map and record the
  workflow id) and the fix, so a new node rule is only metadata:

```ts
@Service()
export class GitNodeRule extends NodeSecurityRule {
	nodeType = 'n8n-nodes-base.git';

	getMetadata() {
		return {
			id: 'git-node-risk',
			title: 'Git node',
			description:
				'Git node is risky and may be used to fetch and run any arbitrary code in the host system. It will be disabled in the next major release, consider disabling it today.',
			severity: 'high',
			showBanner: true,
		};
	}
}
```

### Stored decisions

A new table `security_rule_state`, one row for each rule that has run:

| Column | Meaning |
| --- | --- |
| `ruleId` | Primary key. |
| `ranAt` | When the startup rule ran. |
| `scannedAt` | When a scan last replaced the affected workflows: the startup run or a refresh. |
| `decision` | `resolved` (the run found nothing to fix; for a node rule, no workflow used the node) or `kept` (the item needs a fix). Security rules can do more than disable nodes, so the values do not name an action. |
| `override` | `null` or `resolved`. The **Fix** action in the Security Center sets `resolved`. |
| `overriddenBy`, `overriddenAt` | Who ran the fix, and when. |

- A rule with a row never runs again. This gives "exactly once for each rule in
  the life of the instance".
- A rule whose logic changes in a later release gets a new `ruleId`, so it runs
  once more.

A second table `security_rule_affected_workflow` holds one row for each rule
and workflow that uses the node of the rule. Its key is `(ruleId, workflowId)`,
and both columns have a foreign key with `ON DELETE CASCADE`. The startup run
writes the first rows.

### Keeping the count current

The overview shows the number of affected workflows of each rule. A save
listener keeps it current between startups, as the migration report does with
`MigrationFindingSyncListener`.

- `SecurityRuleRecheckListener` runs on mains. It listens to
  `workflow-created`, `workflow-saved`, `workflow-activated`,
  `workflow-deactivated`, `workflow-deactivated-by-system`,
  `workflow-archived` and `workflow-imported`.
- For each event, the rules that already ran check this one workflow, its draft
  and its published version. The result adds or removes one row in
  `security_rule_affected_workflow`.
- The re-check never changes a decision. A rule decides once. Only its list of
  affected workflows changes.
- Each change writes one row, so two mains that save different workflows at the
  same time cannot lose an update. A JSON list in `security_rule_state` could.
- A deleted workflow takes its rows with it through the foreign key.
- A failed re-check is logged and reported. It never fails the save.

### The Security Center as a soft exclude source

The module registers `SecurityCenterSoftExcludeSource` with
`NodeSoftExcludeService` on every instance type. Its `load()` reads
`security_rule_state` and maps each node rule to an entry:

| Rule state | When | Soft exclude entry |
| --- | --- | --- |
| **Resolved** | `override` is `resolved`, or `override` is `null` and `decision` is `resolved` | `excluded` |
| **Blocked** | `override` is `null` and `decision` is `kept` | `blocked` |

The entry's `reason` holds the rule's description and a link to its item in the
Security Center.

On workers and webhook processes, the module only registers the source. It
does not run rules or serve the page.

### Startup flow

Nodes load **before** the DB connects (`BaseCommand.init` calls
`LoadNodesAndCredentials.init()` before `dbConnection.init()` and `migrate()`).
So the rules and soft exclude run after the migrations, before the server
accepts requests and before workflows activate:

```mermaid
sequenceDiagram
    participant Cmd as BaseCommand.init
    participant Load as LoadNodesAndCredentials
    participant DB as Database
    participant SC as Security Center
    participant SE as NodeSoftExcludeService

    Cmd->>Load: init() — loads all nodes, applies NODES_EXCLUDE
    Cmd->>DB: init() + migrate()
    Cmd->>SC: runStartupRules() (main only)
    SC->>DB: read security_rule_state
    alt some startup rules have no row
        SC->>SC: acquire lock (LockService)
        SC->>DB: re-read rows (another main may have written them)
        SC->>DB: one shared scan for the rules without a row
        SC->>DB: write rows
        SC->>SC: release lock
        opt a rule wrote a decision
            SC->>SE: publishReload(), so running instances reload
        end
    end
    Cmd->>SE: refresh() on mains, reload() on workers after subscribe
    SE->>SC: load() of SecurityCenterSoftExcludeSource
    SE->>Load: exclude nodes, remove versions, block nodes, postProcessLoaders()
    opt main and entries changed
        SE->>SE: publish reload-soft-excluded-nodes
    end
```

- Only main instances run rules. `LockService` (Redis in queue and multi-main
  mode) makes sure only one main runs them. The second main re-reads the rows
  after it gets the lock and finds them there.
- Workers and webhook processes never scan. They get the result through soft
  exclude.
- A decision always reaches the running instances. After the startup run
  writes a decision, the main publishes `reload-soft-excluded-nodes`. The main
  itself loads the decisions later in its startup. A Fix and a Refresh that
  writes a decision call `refresh()`, which reloads and publishes.
- A failed startup run does not stop n8n. The runner logs the error, and the
  main starts with the node enabled. The rule runs again on the next startup or
  on a Refresh.

### The scan

All pending rules share **one scan pass**, as the migration report does
(`BreakingChangeService.getAllWorkflowRulesResults`). Adding a rule adds
in-memory work for each workflow, not another read of the workflow table.

1. The runner collects the rules without a row and calls `reset()` on each.
2. It builds one SQL prefilter from the `prefilterNodeTypes` of all those rules,
   joined with `OR`:
   `WHERE nodes::text LIKE '%n8n-nodes-base.git%' OR nodes::text LIKE '%…%'`
   (no `::text` on SQLite). If one rule has no `prefilterNodeTypes`, the runner
   reads all workflows.
3. It pages through the matching workflows with keyset paging in batches of
   100, as in `findMigrationScanPage`. For each page it loads the published
   versions with one `IN (...)` query.
4. For each workflow version it parses `nodes` once, runs `groupNodesByType`
   once, and calls `inspectWorkflow` on every pending rule. A rule ignores
   workflows that only matched the prefilter of another rule.
5. After the last page it calls `produceResult()` on each rule and writes all
   rows.

- The `LIKE` also matches prefixes and parameter values. So the node rule
  checks `node.type` in the grouped map, and for a version rule also
  `node.typeVersion`.
- A node rule also counts the generated tool variants of its node, for example
  `gitTool` and `gitHitlTool`. Soft exclude disables these variants with their
  base node, so a workflow that uses Git only as an AI tool is affected too.
  The prefilter `%n8n-nodes-base.git%` already matches the variants.
- If one rule throws in `inspectWorkflow` or `produceResult`, only that rule
  gets no row. The other rules still store their results.
- The scan reads the draft (`workflow_entity.nodes`) and the published version
  (`workflow_history` row of `activeVersionId`) when they differ.
- Cost estimate (not measured): a sequential read of the `nodes` column. This is
  under a few seconds for 10k workflows and tens of seconds for 100k. We will
  measure on a seeded instance before we finalize.

### Security Center page

- A new settings page in the existing **Security** section of the settings
  menu, next to the current security settings.
- The page lists one item for each rule, with its title, severity, description
  and state:
  - **Resolved automatically**: no workflow used the node at startup. The overview does not list these items, because the owner has nothing to do.
  - **Action recommended**: workflows use the node, so changes to it are
    blocked.
  - **Resolved by owner**: an owner ran **Fix**.
  - **Allowed by OVERRIDE_SOFT_EXCLUDE**: the admin lists the node of a node rule in
    `OVERRIDE_SOFT_EXCLUDE`, so the decision does not apply.
- A click on an item opens the item view (see below).
- As in the migration report, the page has two tabs. **Workflow issues** lists
  the `workflow` rules, with the number of affected workflows. **Instance
  issues** lists the `instance` rules. Each tab shows the number of items that
  need action.
- The action bar shows when the rules were last scanned (the latest
  `scannedAt`), an **Export** button and a **Refresh** button.
  - **Export** downloads the overview as a CSV file that the server builds,
    with one row for each listed rule.
  - **Refresh** (`securityCenter:manage` only) scans for every rule in one
    pass, under the startup lock. A rule without a decision, for example after
    a failed startup run, gets one. A rule with a decision keeps it and gets the
    affected workflows of the new scan. A new decision refreshes the soft
    exclude list and the banners.
- New scopes `securityCenter:list` and `securityCenter:manage`, for the
  instance owner and admins only.
- All UI text uses `@n8n/i18n`.

### Item view and fix

A click on an item in the Security Center opens an item view, at
`/settings/security-center/:ruleId`. It works like the rule view of the
migration report (`MigrationRuleDetail.vue`).

**What the view shows.**

- The header: title, severity, description and state.
- A "How to fix" panel. It says what **Fix** does, before the user clicks it.
- A table of the affected workflows: name, project, owner, published or not,
  number of executions, last execution, last update. A click on a row opens the
  workflow.
- One action: **Fix**. A **Resolved** item has no action.

**Stored workflow list.** The view reads the affected workflows that the last
scan stored. The save listener keeps them current, so opening the view does not
scan. Only a button click scans: **Refresh** on the overview, and **Fix**,
which scans again before it changes anything. A rule without a stored result,
because its startup run failed, shows its texts with a **Try again** button.
That button runs the same scan as **Refresh**.

**What Fix does.** A rule can declare a fix:

```ts
interface ISecurityRuleFix {
	/** The text of the "How to fix" panel and the confirmation. */
	describe(affected: AffectedWorkflow[]): SecurityFixDescription;
	apply(affected: AffectedWorkflow[], user: User): Promise<SecurityFixResult>;
}
```

The node rule base class has one fix for all node rules, so the Git node rule
needs no code for it. The fix runs these steps in this order:

1. **Scan again.** Get the current affected workflows, so the fix also covers
   workflows that changed after the user opened the view.
2. **Unpublish** every affected workflow that is published, with
   `WorkflowService.deactivateWorkflowAsSystem()`. We add `'security-center'`
   to `SystemDeactivationReason`, so the audit log and events show why the
   workflow stopped.
3. **Change the decision.** Set `override` to `disabled`, with `overriddenBy`
   and `overriddenAt`.
4. **Call `NodeSoftExcludeService.refresh()`.** Soft exclude reads the new entry
   (`excluded`), removes the node from the loaders without a restart, and tells
   the workers and the other mains.

- The fix unpublishes first, so no published workflow keeps a trigger for a
  node that no longer loads.
- If an unpublish fails, the fix stops before step 3 and returns the failed
  workflows. The node stays blocked, and the user can try again. The
  workflows that the fix already unpublished stay unpublished.
- Drafts that contain the node keep it. When a user opens such a workflow, the
  node shows as unknown, and the user removes it or replaces it.
- A confirmation modal lists the workflows that the fix will unpublish, before
  the fix runs. It says that running executions of these workflows can fail. It
  follows the archive confirmation of the migration report
  (`ArchiveWorkflowsModal.vue`, `useArchiveFlow`).

**API.**

| Route | Scope | Purpose |
| --- | --- | --- |
| `GET /security-center/rules` | `securityCenter:list` | The overview, with stored counts and the latest scan date. |
| `POST /security-center/rules/refresh` | `securityCenter:manage` | Scans for every rule again and returns the overview. |
| `GET /security-center/rules/export` | `securityCenter:list` | The overview as a CSV file. |
| `GET /security-center/rules/:ruleId` | `securityCenter:list` | The item view, with the stored affected workflows. |
| `POST /security-center/rules/:ruleId/fix` | `securityCenter:manage` | Runs the fix. |

**Reuse from the migration report.**

- **Backend:** the workflow metadata for each row (statistics with one
  `IN (...)` query and `summarizeExecutionStatistics`, published state, last
  update), keyset paging, and the single-rule scan.
- **Frontend:** the rule view layout, the workflow table with its filters and
  sort (`workflowFilters`, `workflowSort`, `WorkflowFiltersPopover`),
  `HowToFixPanel`, `ImpactTag` (as the severity tag), and the
  confirmation flow of `useArchiveFlow`. These live in
  `features/settings/migrationReport/`. We move the parts that are not specific
  to migrations into a shared folder, for example
  `features/settings/findingsReport/`, and both pages use them. Pure Vue
  components that are generic enough go to `@n8n/design-system`.

### Rule banners

A rule with `showBanner: true` also shows its `description` as a banner at the
top of the instance. The banner shows once: when a user closes it, n8n
remembers this and does not show it again.

- **When it shows.** Only while the item needs action. For a node rule, that is
  the **Action recommended** state: workflows use the node and no override is
  set. A node that n8n disabled automatically gets no banner, because no
  workflow used it.
- **Who sees it.** Users with `securityCenter:list`. Other users cannot act on
  the warning. The banner links to the rule's item in the Security Center.
- **Name.** Each rule banner has the name `security-rule-<ruleId>`. We add
  this pattern to `bannerNameSchema`, next to the existing
  `dynamic-banner-<id>` pattern.
- **Dismissal.** Closing the banner calls the existing
  `POST /owner/dismiss-banner` endpoint. `BannerService` adds the name to the
  `ui.banners.dismissed` setting in the database. This is instance-wide: when
  one admin closes the banner, no user sees it again, also after a restart.
- **Data to the frontend.** `FrontendService` adds the active rule banners to
  the frontend settings (rule id, text, severity). It leaves out the names that
  are in `ui.banners.dismissed`. The banners store adds them to the banner
  stack, as it does for the other banners.
- **Text.** The banner text comes from the backend, so it is translated with
  backend i18n, or it stays English as the Security Audit texts do today.
- A rule whose banner text changes in a later release gets a new `ruleId`, so
  the new banner shows once more.

### Telemetry and logs

- Log each rule result at `info`, with the rule id and the number of affected
  workflows.
- Log each soft exclude change at `info`, with the node type, version and mode.
- Send one telemetry event for each rule result and each fix. That tells us
  how many instances still use the node, and when a hard removal is safe.

## Proposed process

To disable a risky node or node version:

1. Make sure that users do not actively use the node or node version. Use the
   [Node popularity trends](https://eu.hex.tech/n8n/app/Node-popularity-trends-034feuORQov1jlCDxuiZHT/latest)
   dashboard. Get agreement from the product and security teams.
2. Implement and merge a security rule for the node or node version.
3. Create a task to remove the node completely in the next major version.
4. Update the node docs. Add a warning that the node is deprecated and that it
   is not available since version x.x.

## Alternatives Considered

1. **The Security Center applies its decisions to the loaders directly (the
   earlier draft of this RFC).** Each rule had an `apply()` step that changed
   `excludeNodes` and the descriptions. We did not pick it, because it mixes
   rules, findings and UI with node loading. Workers would need the rule code,
   and a second source of node decisions would need its own copy of the loader
   logic.
2. **`NODES_SOFT_EXCLUDE` env var (the first draft of this RFC).** n8n ships a
   default list, and the owner restores a node by changing the variable. We
   replaced it with rules, because rules also give the owner a page that
   explains the risk. An env var alone tells the owner nothing.
3. **Extend the Security Audit.** Add the Git node to
   `OFFICIAL_RISKY_NODE_TYPES` and build a UI on top of `SecurityAuditService`.
   The audit only reports. It has no stored state, no run-once logic and no way
   to disable a node. Its reporters could become rules that run after startup later
   (open question 6).
4. **One DB migration for each disabled node.** The migrations table already
   gives "exactly once". We did not pick it because each node then needs a
   migration file, the owner sees nothing in the UI, and product decisions mix
   with the schema history.
5. **Run the rules on every startup, no stored state.** A node then comes back
   as soon as one workflow uses it. It also costs a full scan on each restart.
6. **Add the node to the default `NODES_EXCLUDE`.** This breaks every instance
   that uses the node. It is the hard removal we want to avoid until the next
   major version.

## Risks & Open Questions

- **Environments.** A dev instance without the node disables it. A prod
  instance with the node keeps it. Pulling a prod workflow into dev then fails.
- **Lost refresh command.** If a worker misses `reload-soft-excluded-nodes`, for
  example during a Redis outage, it keeps its old node set until its next
  restart. For an automatic disable this is harmless, because no workflow uses
  the node. After a fix it is not, so the worker could also call `reload()` on a
  timer.
- **Running executions during a fix.** An execution of an affected workflow that
  runs while the fix removes the node can fail. The confirmation modal must say
  this.
- **Workflows with an excluded version.** A workflow that arrives after the run
  with an excluded version fails with `NodeVersionNotFoundError`. The user
  cannot run it until they replace the node with a newer version. The error
  message should use the entry's `reason`.
- **What counts as "used".** Archived workflows, old history versions, pinned
  data and running executions. We propose the draft and the published version
  of all workflows, archived included.
- **Banner dismissal in multi-main.** `BannerService` writes the dismissal to the
  database, but it updates the in-memory config only on the main that handled
  the request. Other mains can show the banner again until they restart. This is
  true for all banners today.
- **Rule failure.** If a rule fails, n8n writes no row, logs the error and
  starts with the node enabled. The rule runs again on the next startup or on
  a Refresh.

## Decision

_Fill this in when finalizing the RFC._

## Feedback Summary (optional)

_After collecting input, summarize key points, trade-offs, or updates made as a
result._
