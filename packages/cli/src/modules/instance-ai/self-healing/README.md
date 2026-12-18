# Self-healing

This directory runs internal investigations and stores accepted results inside `instance-ai`.
It also provides the result review API.

## Automatic investigations

The `workflowExecuteAfter` hook starts self-healing after a saved production failure.
Trigger, webhook, and chat executions qualify. Manual tests, evaluations, Assistant verification,
user retries, child workflows, and error-handler executions do not qualify.
Wait/resume and existing crash recovery use the same hook and saved source metadata.

The trigger respects workflow and instance settings for saving failed executions.
Normal execution pruning still applies. It creates no snapshots or retention exceptions.
Workers relay only the workflow and execution IDs through the existing pubsub channel.
Worker and webhook processes wait for relay publication before the hook returns.
Main processes start admission in the background after the execution save finishes.
Admission does not delay execution completion and can be lost during shutdown.
Main processes call the investigation service. Each workflow can have one unfinished investigation
or open result. Different workflows can have investigations at the same time, subject to Agents queue limits. The database claim prevents duplicate investigations.
The agent runs in the background after admission.

`N8N_INSTANCE_AI_WORKFLOW_SUGGESTIONS_ENABLED` defaults to `true`. Set it to `false` on each process before startup to turn off investigations and review routes.
The main process registers the internal provider when the Agents module loads. The Assistant chat runtime flag does not control registration.
If a notification is lost or admission fails, the producer does not retry it.
A later eligible production failure can start a new investigation. Free capacity alone does not start one.
Trigger errors do not interrupt execution completion or normal error workflows.
There is no catch-up queue or recovery of agent output that failed to save.

## Run an investigation

Call `SelfHealingInvestigationService.start(input)` from backend code.
Keep `N8N_INSTANCE_AI_WORKFLOW_SUGGESTIONS_ENABLED` enabled (`true` by default) before startup.
Supply `projectId`, `workflowId`, and the original failed `executionId`.
The producer selects the project configuration and checks the enabling user’s current access.
A selected-workflow configuration takes precedence over all-workflow coverage, even when paused.
The call returns `null` when no enabled configuration authorizes the investigation.
On Cloud, it returns `null` when the PostHog instance flag is off. See [Availability](#availability).
It also returns `null` for a new failure during a Could not fix cooldown. See [Investigate again](#investigate-again).
It captures the baseline with `WorkflowSuggestionService.captureBaseline()`.
The run keeps the captured baseline in memory. The investigation stores only the published version
ID, which the cooldown reads.
The workflow must be fully published. The failure must belong to its current published version.
Manual and evaluation executions are ineligible.
Credential and network failures can still need investigation.

The producer checks execution metadata without loading execution data.
It passes the execution ID to the agent. The agent reads details through the existing execution tools.
Execution reads use the normal Assistant access checks. The agent can inspect other executions
that the actor can access, including executions from related workflows.
The execution must remain saved and readable. Investigation inputs contain no execution payload.

The call returns `{ kind: 'investigation', investigationId }` or
`{ kind: 'result', resultId }` for an existing open result.
A workflow can have one unfinished investigation or open result.
An unfinished investigation blocks the workflow across projects and configurations.
An open result blocks investigations only in the workflow's current project.
An open result also blocks investigations of each workflow that has a pending suggestion in it.
This also applies when the result belongs to another configuration, whose reviewers are the only ones who see it.
Repeated starts for the same failed execution return the original investigation, including after completion.
Automatic triggers and eligibility for a new failure remain the caller's responsibility.
When an access check fails, the producer pauses the configuration. Another eligible user must
explicitly enable it before new work can start.
User deletion also removes that user's investigations and results.
Leaving the project does not delete those records or necessarily remove globally granted access.
The user who re-enables self-healing becomes the background user for new investigations.
Re-enablement does not change the background user recorded on an existing investigation.

SelfHealingRunner creates one Agents thread per investigation and queues one hidden turn.
The investigation run ID identifies the message. Agents assigns a separate execution ID.
Only the investigation ID goes into the turn options. The producer returns after queue admission.

SelfHealingAgentProvider checks the thread owner, project, current configuration,
failed execution, and published version again. The investigation service saves the report before
the provider releases and removes the sandbox.

The backend binds `verify_candidate({ workflowId, filePath, validationOnly?, triggerNodeName?, inputData? })` to this investigation.
It checks current access before it reads and compiles the candidate against the captured baseline.
The workflow ID selects the baseline. The run tries to admit a workflow that is not a target yet.
A workflow that the run cannot admit fails validation. The error gives the reason.
The file must declare the same workflow ID. Otherwise, validation fails with `candidate_workflow_mismatch`.
The candidate keeps the settings of the baseline, so it runs on the engine of the baseline.
Validation checks the candidate for that engine. When the file sets another `engineType`,
validation fails with `candidate_engine_changed`.
With `validationOnly: true`, it returns structural checks without execution.
For execution checks, the agent selects the failed trigger and supplies its test input.
The tool passes these options to the existing verification runner. Each call tests one trigger.

`SelfHealingAgentService` does not write workflow files. The starting message gives the name and ID
of the triggering workflow. The agent opens a workflow with the `get_workflow_as_code` tool.
This tool writes the source to a workspace file. All files use one sandbox.
Reads of a target return its captured baseline. The agent cannot select another version.
The triggering workflow is always a target. Sub-workflows become targets when the agent reads or verifies them.
See [Sub-workflows](#sub-workflows). Reads of other workflows are for context only.
The agent edits the workflow that causes the failure. This can be a sub-workflow.

The dedicated `self-healing-v1` agent can read workflows, executions, data tables, and node metadata.
It can read and edit workspace files, run sandbox commands, and call `verify_candidate`.
Self-healing respects blocked web search and URL fetching permissions.
Other research permission modes do not need interactive approval.
The agent has no save, publish, credential setup, MCP, browser, or delegation tools.
It does not request user confirmation or start follow-up runs.

The agent calls `submit_investigation` with `outcome`, `summary`, `report`, and `candidateWorkflowIds`.
A valid submission ends the turn without another model call. The agent can correct a rejected
submission. If it ends with text alone, the host reminds it once when the turn can continue.
Without an accepted submission, the investigation stores no result.
`candidateWorkflowIds` lists the IDs of the changed workflows. It is empty when there is no candidate.
`fix_ready` requires at least one ID. `could_not_fix` excludes them.
The run remembers the last file of each target that passed validation in `verify_candidate`.
The host rejects the submission if any listed ID lacks a validated file. It removes duplicate IDs
and returns a candidate compiler for each file with the baseline of its target.
Final compilation compiles every candidate. One failure fails the whole investigation.
If a candidate has mocked credentials or placeholders, the producer changes `fix_ready` to `needs_you`.
It keeps the candidates and replaces the report with setup instructions for all of them.
Each changed candidate becomes one suggestion of the result. Unchanged candidates are omitted
and do not add setup instructions.
A `fix_ready` result without a changed candidate is rejected.
Before it saves the result, completion locks every target workflow in ID order.
It rechecks each baseline and edit access in the same transaction.
A stale member or a pending suggestion of another result rolls back the whole group.
Unknown usage measurements stay null. The invocation claims measured credits once.
Callers must not claim those credits again.

Each invocation starts with empty conversation history. Agents stores the thread, messages,
checkpoints, and execution records. The internal provider has no user-facing conversation,
even for the actor. Account credit updates omit the thread ID and thread total.
An interrupted investigation cannot resume as ordinary chat.

`SelfHealingInvestigationService` owns admission, final candidate compilation, and acceptance.
When parameter sharing is disabled, candidate source omits node parameters and verification is unavailable.
`compileCandidateWorkflow()` reuses the builder compiler, credential resolution, and save preparation.
It uses the captured baseline for existing IDs, setup values, and layout. It keeps baseline workflow
fields outside the candidate graph. Verification also runs the builder's credential permission check.
Suggestions only change nodes and connections. Node-group edits are not supported.
Apply runs the normal save validation on the retained groups.
Unchanged candidates can be checked. Final acceptance must require a useful change for a suggestion.
Recheck the baseline before saving the result. A successful execution is not required to store useful changes.
There is no public launch endpoint.

## Investigate again

Admission blocks new investigations while a Fix ready or Needs attention result is Open.
The result stores its `reviewState`. A Fix ready or Needs attention result starts `open`. A Could
not fix result starts `closed`. When the first suggestion of a result closes, the result gets the
same state: `applied`, `outdated`, or `dismissed` for a discarded suggestion. The state stays when a
workflow deletion removes the suggestions.

For a Fix ready or Needs attention result, dismissal, discard, or outdated reconciliation permits
another eligible production failure on the same published version. Apply saves a draft.
Another investigation requires successful publication and a new eligible failure. Closing a
result, opening the editor, changing a configuration, and publishing do not start an investigation.

A Needs attention report without a suggestion stays Open until dismissed, even after a new publication.

A Could not fix result blocks investigations for 24 hours after its completion. The block applies
to the workflow, its owning project, and the investigated published version. Admission checks
the workflow's current published version before it captures a baseline. A saved draft does not
change that version, so admission skips the failure without an error. The claim transaction checks
again after it confirms that the captured version is still published. Skipped failures do not
extend the cooldown.
Another accepted Could not fix result starts a new cooldown. A different successfully published
version becomes eligible immediately. Both cases require another eligible production failure.
Republishing the same version does not reset the cooldown. No background job clears it.

Pause, resume, and configuration edits do not clear either block. Configuration deletion removes
its history and resets the block. Results from a previous owning project do not block the new project.

Crashes, interruptions, and turn limits without an accepted result release the running claim.
A different eligible failed execution can then start an investigation. The same execution remains
deduplicated. There is no retry cap for runs that finish without a result.

## Configure self-healing

Project Settings provides configuration management for team projects under the existing `project:update` permission.
Only the owner of a personal project can manage the configurations of that project. `project:update` from a global role does not give access.
This check uses the current `project:personalOwner` relation. Chat users have only the viewer role on their personal project, so they cannot manage its configurations.
Personal configurations use `includeAllProjectMembers` with no individual reviewers.
The owner is the only member of a personal project. The shared reviewer rules require current membership and workflow edit access.
Instance owners and admins do not review, list, or open results of another user's personal project. A saved reviewer row for another user has no effect there.
This exception applies only to self-healing configurations. It does not grant `project:update`.
Personal projects show the configurations on their own Self-healing tab, not in Project Settings.
The same rollout flag controls settings, investigations, and reviews.
Each project can have one all-workflows configuration and multiple selected-workflow configurations.
Explicit workflow selections cannot overlap, including when configurations are paused.
Moving a workflow to another project removes its explicit selections. The destination project's
configuration applies to later failures. Moving between folders in the same project keeps selections.
New configurations created in Project Settings start enabled.
The form selects the creator as the initial reviewer when the creator can be selected.
Enabling a configuration records the user whose access authorizes subsequent investigations.

### Sub-workflows

`includeSubWorkflows` lets investigations repair sub-workflows of covered workflows. It does not
start investigations for sub-workflow failures. It defaults to `false`.
When it is set, the agent run tries to admit a sub-workflow when the agent reads its current version
or calls `verify_candidate` for it. Historical version reads do not admit a workflow. The run admits
a workflow only when all of these conditions are true:

- The published version of a target calls it. The run reads `workflowCall` rows of the dependency index.
  Sub-workflows of admitted sub-workflows can also become targets.
- It has no pending suggestion.
- The actor has the same workflow and execution access to it as to the triggering workflow.
- A reviewer can edit it and all current targets, so a reviewer can always see the result.
- The baseline capture succeeds. The workflow must have edit access and no unpublished changes.
- It is in the project of the triggering workflow.
- The run has fewer than `MAX_SUB_WORKFLOW_TARGETS` sub-workflow targets.

The run captures the baseline of an admitted workflow and serves all its later reads from it.
Reads of a workflow that is not admitted return the live workflow. The agent cannot verify it.
`get_workflow_as_code` returns its source inline without a file, with the reason in the note.
The run admits one workflow at a time. It checks a workflow that is not admitted again on each
read, because a new target can make it eligible.
Sub-workflows get no admission reservation.

### Reviewers

Only current members of the configuration's project are reviewers.
In team projects, instance owners and admins are implicit members, as Project Settings shows.
They do not need a project relation. Other global roles do not make a user a member.
Personal projects have no implicit members.
A configuration can select individual members, the project members group, or both.
The group stores the `includeAllProjectMembers` flag, not a list of users.
Each check reads current project membership and global roles. A user who joins the project, or who
becomes an instance owner or admin, joins the group. A reviewer who loses one membership source
stays a member while the other source remains. A user with no explicit or implicit membership
stops being a reviewer, also when selected individually.
The individual picker offers enabled members who can edit a project workflow. The access can come
from a project role, a global role, or a workflow share. Save accepts the same members, so a
selected reviewer stays valid after a role change while a share still gives edit access.
Existing permissions still apply. A reviewer reviews a result only with edit access to its
workflow, from a project role, a global role, or a workflow share.
Admins can manage and enable a team configuration without being selected as a reviewer.
The configuration must have at least one enabled reviewer with edit access to a covered workflow.
Save and enable reject the configuration otherwise. When an access check finds no
such reviewer, the configuration pauses.

Pause stops new investigations and prevents results from being saved while paused.
After an explicit pause commits, the service requests cancellation of its unfinished investigations.
If the queue discards a pending turn, the service closes its claim immediately as cancelled.
A running turn closes its own claim when it stops.
Agents removes pending input and sends a stop request to the main process that owns the execution.
Re-enabling permits future investigations. It does not resume canceled agents.
Saved results remain available to assigned reviewers while the configuration is paused.

A result groups its suggestions, one for each changed workflow. Reports without changes have no suggestion.
Removal deletes the configuration. Foreign keys cascade deletion to selections, reviewers,
investigations, results, their suggestions, and suggestion activity.
Removal collects unfinished investigations before deletion and requests cancellation after commit.
Cancellation is best-effort. A failed request does not fail a committed pause or removal.
A rolled-back pause or removal does not request cancellation.
Cancellation can arrive late, so result acceptance still checks the configuration and abort signal.
If cancellation misses a run and the configuration resumes before completion, its result can be saved.
Late completion skips missing configurations and investigations.
Already applied workflow changes remain saved.
Admission and result acceptance coordinate with pause and removal through a short configuration
row lock. Agent execution stays outside database transactions.

## Verify a candidate

Each call compiles the current workspace file. `candidateChecksum` identifies the compiled candidate.
Verification uses the captured baseline even if the saved workflow changes. Completion rejects outdated results.
Validation and execution evidence are separate. Edits require another check.
The tool reuses the builder simulation planner, execution adapter, and coverage analysis.
Credential changes use the normal builder rules. The response includes resolved and missing credentials.
Nodes with mocked credentials use the same simulation rules as builder verification.
It returns node previews, failures, simulated nodes, and nodes that the run did not reach.
Some nodes execute against external services under the existing simulation rules.

Full verification creates an archived, unpublished temporary workflow with a backend-assigned ID.
It copies the candidate graph and the original runtime state. Execution writes affect this copy.
The saved workflow, its history, and its published version remain unchanged.

The service copies findings into the tool response before cleanup. It stops unfinished executions
and deletes terminal executions and their temporary workflow. Canceled executions remain for
24 hours after their stop time. If the stop time is missing, cleanup uses the temporary workflow's
creation time. The existing prune task retries records older than 24 hours.
A namespaced resource record keeps cleanup ownership after the investigation thread is deleted.
No suggestion row is created by verification.

## Store a result

The runtime validates final output. The producer compiles the current content of the file that last passed validation for each listed workflow.
It applies the shared text filter to the final summary and report before storage.
It keeps both fields within their output limits after replacement.
It passes the report, runtime usage, and compiled graph directly to the result service.
A credit-claim failure leaves unknown credits and does not discard valid output.

`SelfHealingResultService.complete(...)` receives the captured baseline from the run and prepares
the optional suggestion through `WorkflowSuggestionService`. It rejects a baseline from another
investigation. It rechecks access and the captured baseline, then saves the result, its
suggestions with `selfHealingResultId`, submission activity, and investigation completion in one
transaction. Cancellation before acceptance rolls back the result and its suggestions.
Once the completion commits, a later cancellation does not change it to a canceled run.
A repeated completion returns the saved result.
A failed transaction releases the investigation claim. The report is not saved for retry.
Changed baselines and lost access stop completion without creating a result.

**Rolling upgrade to Agents:** Stop new investigations and let active investigations finish before
you upgrade the first main. Resume investigations only after all mains use the same runtime. During
a mixed-version rollout, each runtime can mistake the other runtime's live investigations for
interrupted runs after the two-minute grace period. Those investigations can lose their results.

At startup and during scheduled cleanup, the producer gives new claims two minutes to enter the queue.
It keeps a claim while input is pending or an execution is running. If neither exists, it closes
the unfinished investigation without a result. A failed status lookup leaves the claim for the next check.
A separate scheduled task checks unfinished claims every minute, even when data pruning is disabled.
After 24 hours, cleanup closes the claim and requests cancellation even if the execution still sends
heartbeats. A failed cancellation does not block new investigations.
Investigation cleanup failures do not block Assistant data pruning or temporary workflow cleanup.
Investigation cleanup remains available when new investigations are disabled.
Agents records the execution status. Investigation telemetry records the termination reason.
Completion releases the investigation claim. An open result then prevents new investigations.
Apply, discard, dismissal, and outdated reconciliation use the existing suggestion lifecycle.
Call `complete()` only for accepted investigation outcomes. Technical failures without an accepted result stay
in internal run records and do not create a report or suggestion.
The investigation instructions must keep sensitive values out of reports, summaries,
suggestion explanations, and error context. The text filter handles recognized patterns.
It does not remove arbitrary private information.

| Outcome         | Suggestion | Actions                                                    |
| --------------- | ---------- | ---------------------------------------------------------- |
| `fix_ready`     | Required   | Apply and publish, Continue in Assistant or editor, Discard |
| `needs_you`     | Optional   | Continue in Assistant or editor, Discard                    |
| `could_not_fix` | None       | None. The result closes automatically                       |

The summary is a plain-language title with at most 80 characters.
The agent writes the report as one Markdown string with two sections: **What happened**
and **What changed**. The prompt asks for fewer than 150 words. Verification limits,
blockers, and next steps belong under **What changed**. The stored report size limit
remains 50,000 characters. Existing reports remain readable.

Usage contains `turns` and `durationSeconds`.
The runtime selects the usage shape before setup from the AI service proxy setting.
Credit usage contains `credits` and no token counts.
Token usage contains `promptTokens`, `completionTokens`, and `totalTokens`, with no `credits` field.
Each variant requires all its fields. Individual measurements can be null when unknown.
A failed credit claim keeps `credits: null`. The presence of the field identifies credit usage.
The runtime passes token measurements to the existing credit service in both cases.
The credit service decides whether to bill the run.
The producer uses one runtime invocation. Persistence stores its usage without charging it again.
Credit billing still uses token counts from the existing runtime billing path.
Recovery closes interrupted investigations without a result. It does not infer a new usage shape.

Configuration, workflow, original-project, and background-user deletion cascade to the result.
Result deletion cascades to its suggestions. Suggestion deletion keeps the result.
Execution pruning and private-thread deletion do not remove reports or the stored execution ID.
Execution references can point to either execution engine. Reads check current workflow and
execution read access and workflow association. Missing or inaccessible execution references
return `unavailable` without an ID. Execution lookups use the normal transport timeout.
The review UI owns loading feedback while result details are fetched.

## Review a result

Routes use `/projects/:projectId/workflows/:workflowId/self-healing-results`:

- `GET /:resultId`
- `POST /:resultId/approve-and-publish`
- `POST /:resultId/apply`
- `POST /:resultId/dismiss`

Project members who are assigned reviewers or, when selected, part of the project members group
can review results with current edit access to the triggering workflow and every suggestion
workflow. Approval also requires publish access. Approval accepts only Fix ready results. Apply
accepts Fix ready and Needs attention results that have a suggestion. Apply and approval save every
suggestion of the result in one transaction. Approval then requests publication of each saved
workflow, sub-workflows first. Reviewer filtering applies to Inbox lists, counts, details,
and actions. Each action resolves its suggestions from the result and returns the updated review.
The detail lists the suggestions with the triggering workflow first.
The detail and action responses also return `workflows` and `calls` for the call hierarchy.
`workflows` contains the triggering workflow, each changed workflow, and each unchanged workflow on a
call path between them. `calls` contains the calls between these workflows.
The calls come from the workflow dependency index, so they show the current draft and published
calls, not the versions that the agent read. The walk starts at the triggering workflow. It stays in
the project of the result and stops after 10 levels or 100 workflows. Unchanged workflows that the
reviewer cannot read are left out. A changed workflow without a path to the triggering workflow is
listed without a caller.
Send the editor client ID in `push-ref` for Apply actions.
Read the returned review state before navigating. A competing action can close the suggestion first.
The first successful action closes the result. Later Apply, approval, and dismissal requests return
a conflict and do not save or publish again. An outdated suggestion returns `outdated`.
Apply saves the proposed fix without publishing; the UI opens the editor when `reviewState` is `applied`.
Detail reads do not change suggestion state. Workflow events reconcile stale suggestions, and actions
check the current workflow before writing. When one suggestion becomes outdated, every pending
suggestion of its result closes as outdated. When a sub-workflow with a pending suggestion is deleted,
the result and its other pending suggestions also close as outdated. Deletion of the triggering
workflow removes the result. When the triggering workflow or a
workflow with a pending suggestion moves to another project, the open result closes as outdated. If Apply fails, keep the review open and show the error.

The Discard and close button calls `POST /:resultId/dismiss`.
Dismissal discards every pending suggestion of the result in one transaction, and the result gets the
`dismissed` state. If one suggestion is outdated, dismissal closes all of them as outdated and
discards none, and the result gets the `outdated` state. An open result without a suggestion gets the
`dismissed` state directly.
Dismissal leaves automatically closed Could not fix results unchanged and returns `closed`.
Already applied, discarded, or outdated suggestions keep their existing closure.
Apply uses the existing suggestion action service. An applied result stays applied if publication
returns an error. After the first publication request error, approval stops. For a result with
more than one suggestion, it requests the previous published version of each workflow whose active
version is still the applied version. The first restoration request error stops restoration.
`publishError` describes the first error. `restorationError` describes the restoration request
that returned an error. The response
includes the workflow ID and the recorded applied version of each suggestion. Open the normal editor
for publication status and recovery.

Continuation applies a suggestion to the workflow draft, or dismisses a result without one.
It opens the destination only when the result becomes `applied` or `dismissed`.
For the Assistant, pass `report` to the normal Assistant handoff. Build a workflow attachment
from `workflowId`. Include `execution.id` only when `execution.status` is `available`.
The normal handoff opens a new chat in the clicking user's personal project.
Use the reviewer's personal project, not the result's `projectId`, for this chat.
Load the personal project before the review action. If it cannot load, keep the result open.
Normal chat ownership and tool permissions apply. Do not copy the background conversation or grants.

## Telemetry

The events are in the `SELF_HEALING` domain of `@n8n/telemetry`.
Run `pnpm --filter @n8n/telemetry catalog` for the event names and properties.
Each service calls `Telemetry.track()` at the place where the change occurs.

| Event                                          | Sender                                                             |
| ---------------------------------------------- | ------------------------------------------------------------------ |
| `Self healing evaluated failure`               | `SelfHealingInvestigationService.start()`.                         |
| `Self healing finished investigation`          | `SelfHealingInvestigationService`, also from reconciliation.       |
| `Self healing changed result state`            | `SelfHealingResultService`: `complete()`, `act()` and `dismiss()`. |
| `Instance changed self healing configuration`  | `SelfHealingConfigurationService`.                                 |
| `Instance reported self healing configuration` | `SelfHealingConfigurationSnapshotTask`, one time each day when the instance has at least one configuration. |
| `User viewed self healing result`              | The Inbox result view.                                             |
| `User clicked self healing action`             | The Inbox result view, before the request.                         |

- Each main evaluates a relayed failure. Only the leader reports a skip. The main that
  creates the investigation reports it.
- A main that is not the leader can handle a failure without a relay, for example a webhook
  run that fails before a worker starts it. A skip of that failure sends no event.
- A rare repeat is possible. Analytics keeps one row for each `execution_id`,
  `investigation_id`, or `result_id` with `new_state`.
- Events are sent after the transaction commits. Code in a transaction registers the call
  with `afterCommit()`, and `runInTransaction()` runs it after the commit (`../after-commit.ts`).
- The workflow suggestion code closes a result as outdated. It does not import the result
  service. It emits `self-healing-result-outdated`, and `SelfHealingTelemetryEventRelay`
  reports the result.
- A result sends one state event for each change, also when its fix changes more than one
  workflow. `changed_workflow_count` has the number of changed workflows.
- A chat that starts from a result adds `result_id` and `result_kind` to
  `User launched Instance AI thread`. This links the chat to the result.
- Events never carry an error message, a node name or report text.

## Availability

`N8N_INSTANCE_AI_WORKFLOW_SUGGESTIONS_ENABLED` enables investigations and loads review routes.
The flag defaults to `true`. Set it to `false` before startup to turn them off. Restart n8n after changing it.
The `instance-ai` module must be loaded. Entities and migrations do not depend on this rollout flag.
Saved review services do not require Assistant model availability. Recovery of existing
investigations remains available when the flag is off.

Self-healing requires the n8n Assistant to be enabled and set up. When the Assistant is disabled,
no new investigation starts. The setup check reads the Assistant setup from the database, so it runs
only for a failure in a watched workflow, and when a user creates or enables a configuration. On
Cloud and proxy-managed instances, setup counts as complete.
Self-healing is off on self-hosted Enterprise instances even when the environment variable is on.
Every Cloud plan requires both `N8N_INSTANCE_AI_WORKFLOW_SUGGESTIONS_ENABLED=true` and the PostHog
instance flag `150_self_healing`.
`SelfHealingConfigurationService.isEnabled()` gives the combined decision.
The editor gets the PostHog flag with its other feature flags. It applies the rollout flag,
PostHog flag, and self-hosted Enterprise conditions, but not the n8n Assistant conditions.
The editor reads the PostHog flag at page load only.
Self-hosted instances have no PostHog flag.
When the availability check returns false, no new investigation starts.
The editor hides the self-healing setup when self-healing is off by rollout flag, PostHog flag, or
self-hosted Enterprise license. When n8n Assistant is disabled or its setup is incomplete, the
self-healing settings UI remains accessible with a notice, while creating or enabling a
configuration returns a `BadRequestError`.
When the availability check returns false, `GET /self-healing/status` returns `enabled: false`
and no `setupProjectId`, so the Inbox does not offer the setup. The `self_healing_result` Inbox
source is then disabled unless saved results exist, so Inbox stays hidden when self-healing is its
only source and has no results. The availability check reads no database, so the settings and
each failed execution can call it. Investigations in progress finish, and existing results stay available for review.
PostHog decisions are cached for 10 minutes. A change needs no restart.

The shared Inbox reads result rows through `SelfHealingResultService.listForInbox()`.
It reads counts through `countForInbox()`. Both use current reviewer membership, editor access, and original-project ownership of every
suggestion workflow.
The source selects rows before applying the shared pagination boundary and limit.
The shared API uses `GET /inbox` and `GET /inbox/summary`.
`GET /self-healing/status` tells the Inbox whether a configuration can send results to the current user.
It applies the reviewer and workflow edit access rules of the result list.
It also returns the ID of the user's personal project, where the Inbox offers the setup.
`POST /self-healing/workflows/status` and `POST /self-healing/executions/status` accept up to 100 IDs each for workflow lists, workflow settings, and execution views.
Both endpoints return an empty object when self-healing is unavailable and omit unreadable or empty items.
`configurationId` is null unless the current user can configure that workflow's project.
Open fix counts and execution links apply the Inbox reviewer rules.
An open fix counts for the workflow that triggered it and for each workflow that its pending suggestions change.
`latestOpenFix` identifies the newest open result that the reviewer can open (`updatedAt` descending, then `id` ascending) and follows the same reviewer rules.
Execution links also require `execution:read`, like the execution reference in the result detail.
Open and Closed derive from `reviewState`.
Could not fix results are Closed. Inbox reads do not change either state.
The review UI will provide review screens and chat and editor navigation.
