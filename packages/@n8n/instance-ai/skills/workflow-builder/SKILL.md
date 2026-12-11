---
name: workflow-builder
description: >-
  Load before calling workflow_builder_build_workflow. Once the user wants a
  workflow, load it before you ask about that workflow. Do not load it to ask
  about a request that does not yet say what to build. Use for new one-off
  workflows, edits, repairs and post-build verification of one workflow (not
  requests only to run or inspect a saved workflow), and for its
  credentials, model choices, evaluations and error workflow. For any other new
  workflow, load intent-recognition first when it is listed. If the workflow
  writes Data Tables, load data-table-manager first. Do a one-time request (no
  repeat or trigger words) now, without asking whether to repeat it; for one
  node, load one-off-operations and use execute_node.
---

# Workflow Builder

## Routing & Batching
- Data Tables writes → load `data-table-manager` first.
- Batch one `find_tools` call (`search_nodes`, `get_node_types`, `workflow_builder_build_workflow`, `workflow_builder_verify_built_workflow`) alongside `load_skill`.
- **New:** write `src/workflows/main.workflow.ts` (`workspace_write_file`), then call `workflow_builder_build_workflow(filePath)`.
- **Edit:** reuse existing source file, or call `get_workflow_as_code(workflowId)` (writes bound file + returns `nodes` line index). Read needed lines only, patch with `workspace_str_replace_file`, rebuild with same `filePath` (no `workflowId`). Never re-emit unchanged files. Batch multi-file ops with `workspace_edit_files`/`workspace_read_files`.

## Process
1. **Find nodes:** `search_nodes` (`categories` or short service names). Prefer app-specific triggers over Webhook/Schedule polling.
2. **Type defs:** One `get_node_types` call with ALL service + utility nodes (`Set`, `IF`, `Switch`, `Code`, `Wait`, `Sort`, `Filter`). Obey `@builderHint`, `@default`, enums, credentials, displayOptions.
3. **Real values:** `get_node_parameter_options` for `searchListMethod`/`loadOptionsMethod`/`resourceLocator` when a credential exists; `model-selection` for new models.
4. **Pre-build credentials:** If `setup_credentials` accepts `filePath`, call it alone right after `get_node_types` and wait for `preBuild: true`; else post-build.
5. **Write & build:** Decide node groups now; add `output` fixtures on live nodes feeding IF/Switch verification branches. Call `workflow_builder_build_workflow(filePath)` directly (validates graph, lint, schema — no separate validate step). Fix blocking errors/warnings (on edits, only newly introduced ones). Trace branching/Merge/AI/loop wiring.
6. **Hand off:** Follow `postBuildFlow.instructions` when `postBuildFlow.required: true` (do not call `workflow_builder_verify_built_workflow` directly for direct builds). Keep visible text for the final step unless blocked.

## Placeholders, Credentials & Verification
- If shape is clear, never ask pre-build for setup values (IDs, channels, recipients, credentials, timezone): use `ph('hint')` and `creds: { key: 'Suggested Name' }`. Use `ask_user` pre-build only for intent/topology ambiguity; never ask for secrets.
- Call `list_credentials` early for external services; use `creds: { key: ['Name', 'id'] }` only for user-selected, unambiguous single-match, or existing credentials. Call `search_credential_types` when none exists.
- Claim a workflow works only from `workflow_builder_verify_built_workflow`/`run_workflow` evidence on the claimed path. Stop when verified, setup is routed/deferred, `shouldEdit: false`, or blocked after 1 batched repair per unique failure.
- Knowledge sources: (1) sandbox `knowledge-base/index.json` + `node-types/index.txt` (read `knowledge-base/reference/workflow-builder-guardrails.md` for complex builds); (2) matching skill; (3) `n8n-docs-assistant`; (4) `send_feedback` once. Load references only on trigger: `compositional-workflows`, `credential-choices`, `service-selection`, `data-table-playbook`, `error-workflows`.

## Compact SDK
Native nodes first (`Set`, `Filter`, `IF`/`Switch`, `Sort`, `Remove Duplicates`, `Aggregate`, `Split Out`, `Limit`, `Merge`); JS Code node only for multi-pass or >=3 native nodes (Python only if asked). State goes in Data Tables or Remove Duplicates. Builder code is a static graph (rules: `knowledge-base/reference/workflow-sdk-language.md`); import only used symbols.

- `n('httpRequest@4.3', 'Name', params?, opts?)` / `n('slack@2.3/message:post', ...)` / `n('ai:agent@3.1', ...)` — unified factory for all triggers/nodes/subnodes.
- `fields({ k: '={{ $json.k }}', n: ['={{ $json.n }}', 'number'] }, true)` (Set), `when('={{ $json.x }}', '>=', 80)` (IF/Filter), `cases([['k', l, 'eq', r]], { fallback: true })` (Switch), `rl(mode, val)`, `ph('hint')`, `ref('Node', 'path')`, `fromAi(key, desc)`.
- Plain `'={{ ... }}'` expressions (`$json` = immediate predecessor only; use `ref(...)` in subnodes/fan-in/after writes).
- `opts`: `{ creds: { key: 'Name' | ['Name', 'id'] }, model, tools, memory, outputParser, id, onError, executeOnce, output }`. Inline single-use nodes; `const` only for multi-use nodes.

```ts
import { workflow, n, fields, when, rl, ph } from '@n8n/workflow-sdk';

export default workflow('Lead Router')
  .to(n('webhook@2.1', 'Webhook', { path: 'acme-leads', httpMethod: 'POST' }))
  .to(n('set@3.4', 'Normalize', fields({ email: '={{ $json.email }}', score: ['={{ $json.score }}', 'number'] }, true)))
  .to(n('if@2.2', 'Is Hot', when('={{ $json.score }}', '>=', 80)))
    .onTrue(n('slack@2.3/message:post', 'Alert', { channel: rl('id', 'C123'), text: '=Hot: {{ $json.email }}' }, { creds: { slackApi: 'Slack' } }))
    .onFalse(n('httpRequest@4.3', 'Store', { method: 'POST', url: ph('CRM URL') }));
// Fan-out: .onFalse([a, b]). Switch: .onCase(0, a). Merge: .to(m.input(0))/.input(1).
// Loop: .to(n('splitInBatches@3', 'Loop', { batchSize: 10 })).onDone(d).onEachBatch(s) (auto-loops). Errors: .onError(h).
```

## Node Groups
{{GROUPING_GUIDANCE_PLACEHOLDER}}
Use `.group(name, members, description)` (`members` = node names or handles; rules in `knowledge-base/reference/node-groups.md`). Fix dropped-group warnings and rebuild. On `GROUPING_DECISION_MISSING`, add groups or pass `groupingDecision: 'not_warranted'` + `groupingReason`; justify any remaining top-level items >{{TOP_LEVEL_ITEM_CEILING_PLACEHOLDER}}.

## Completion
End with one concise sentence (workflow name, change, ID). State plainly if setup is required (never tell the user to leave the Assistant panel). For Webhook/Form/Chat Triggers, follow Trigger URL Sharing in `post-build-flow`.
