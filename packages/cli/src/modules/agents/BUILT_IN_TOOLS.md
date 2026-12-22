# Built-in agent tools

This document lists the built-in tools that the runtime attaches to an agent. It explains what each tool does and when the runtime attaches it.

The runtime attaches these tools in [`agent-runtime-reconstruction.service.ts`](./agent-runtime-reconstruction.service.ts). The main entry points are `injectRuntimeDependencies` and `attachTopLevelTools`.

## Before you add a built-in tool

Keep the number of built-in tools low. A long tool list costs tokens and makes tool selection harder for the model. Native tool search can defer definitions. Unsupported routes load the full catalog into the model context.

- Check the list in this document first.
- Extend an existing tool when it covers the use case. Do not add a similar tool.
- Update this document when you add, remove, or change a built-in tool.
- Put the name constant in a lightweight constants module, and add it to `tools/reserved-tool-names.ts`, so that save and publish reject a user tool or a vector store with that name.

## Tool visibility

The runtime enables native tool deferral during agent reconstruction. Direct
OpenAI Responses routes use native tool search from GPT-5.4, except GPT-5.4 Nano.
Direct Anthropic Messages routes use it from Claude 4.5. Numeric version rules
include later versions and dated snapshots. See the
[native deferral policy](../../../../@n8n/agents/docs/prompt-caching.md#native-tool-deferral).
The runtime checks the selected model and effective endpoint before each run.
Other providers, older versions, unknown model ID formats, Chat Completions,
custom endpoints, and Gateway credits use the complete eager catalog.

These local tools stay eager when they are attached:

- `workspace_read_file`
- `workspace_read_files`
- `workspace_read_tool_result`
- `workspace_write_file`
- `workspace_str_replace_file`
- `workspace_edit_files`
- `workspace_execute_command`
- `load_skill`: loads attached skill instructions or a linked text file by its path relative to the skill folder. For a linked file over 72 KiB, pass the `offset` from the truncation note to read the next part. The tool truncates instructions over 72 KiB and does not page them.
- `mark_session_failed`
- `create_plan`
- `read_plan`
- `update_plan`
- `close_plan`
- `background_jobs`
- `wakeup_timers`
- `send_feedback`
- `import_files`
- `find_file`, `search_text` and `read_file`
- `browser_start_session`

Planning and Continue must not depend on tool discovery. Their schemas stay
in model context when the tools are attached. The existing feature flags and
runtime rules still control whether the tools are attached.

`import_files` and the knowledge tools are eager only when the runtime
attaches them. Their names enter the eager list with them, so on an agent
that does not get them, a user tool with one of these names stays deferred.
A user tool never shares a name with an attached built-in tool: the SDK
refuses two static tools with one name when the agent builds. Save rejects a
new user tool or vector store whose tool name is a built-in name. An agent that
already uses such a name stays editable and runs until the built-in tool
attaches. Publish reports every such name. The runtime
sets the eager list once more after it attaches them, because the builder
replaces the list on each call. Nothing else tells the model that an agent
has knowledge, so the knowledge tools must not hide behind a tool search.

Other eligible local tools are deferred. This includes built-in, custom,
workflow, node, integration, memory, and MCP tools. Provider-native tools stay
eager. A local tool also stays eager when it has an explicit cache marker or
`deferLoading: false`.

The channel tool `do_not_respond` also stays eager when attached.
Its definition sets `deferLoading: false` for both supported native search providers.

Deferral changes model visibility only. All authorized handlers stay in the
execution registry. Validation, approval, and cancellation use the same paths.
The catalog, tool order, and instructions stay stable during discovery. Search
results stay in conversation history through memory and approval resume.

The same policy applies to inline and delegated children. The runtime checks
each child's selected model. There is no feature flag or Agent Builder setting.

## Tools attached to every agent

### `get_environment`

- Purpose: Returns the current date and time in ISO format, the instance timezone (IANA), and the day of week. The model calls it when it reasons about "today", deadlines, or schedules.
- Attach condition: Always attached.
- Source: [`tools/environment-tool.ts`](./tools/environment-tool.ts).

### `read_binary_data`

- Purpose: Reads a file by its fileId, or by `sandbox:<path>` for a file of `outputs/`. The tool checks that the thread can read the file and that its bytes are still in storage. Other types than images, PDFs and text return an error.
  - Images and PDFs go to the model as file parts. The model must support the type: PNG, JPEG, GIF and WebP for images. The limit is the chat attachment size (10 MB). The file stays attached in later model calls, under the same budget as user files. A file outside the budget shows the text `[File "<name>" (fileId: <id>) is not attached now.]`.
  - The tool description tells the model to read a file that is not attached now again, and not to read a file that is already attached.
  - Text files (up to 200 KB) go into the tool result as text, one time. The tool result size guard applies to them, and later model calls do not load them again.
- Attach condition: The agent is not an inline agent.
- Source: [`tools/read-binary-data.tool.ts`](./tools/read-binary-data.tool.ts).

## Tools attached to workflow-invoked agents

### `fetch_input_data`

- Purpose: Returns the data that the calling workflow passed into the agent step: the current input item, or all input items. A JMESPath `query` returns a part of the data without truncation.
- Attach condition: A workflow calls the agent (the Message an Agent node). It is attached for each call.
- Source: [`tools/input-data-tool.ts`](./tools/input-data-tool.ts). The workflow execution service adds it in `buildWorkflowExtraTools`.

### `fetch_workflow_context`

- Purpose: Lists the executed nodes of the calling workflow, and returns the output data of one of them. A JMESPath `query` returns a part of the data without truncation.
- Attach condition: A workflow calls the agent, and the node enables "Allow agent to access other nodes' data".
- Source: [`tools/workflow-context-tool.ts`](./tools/workflow-context-tool.ts). The workflow execution service adds it in `buildWorkflowExtraTools`.

## Workspace and knowledge tools

Attach condition: The sandbox is on and the agent is not an inline agent. The runtime attaches them through `agent.workspace(...)` in `attachWorkspaceAndKnowledge`. A delegated sub-agent gets the same tools scoped to its own folder in the parent workspace.

When sandbox egress is disabled by the instance policy (`N8N_AGENTS_AI_SANDBOX_EGRESS_POLICY`) or the agent's `config.sandboxEgress` setting, the workspace instructions state that outbound network access is disabled. This applies to parent agents and delegated sub-agents. When egress is enabled, the instructions omit this note.

Source: [`packages/@n8n/agents/src/workspace/tools/`](../../../../@n8n/agents/src/workspace/tools/).

| Tool | Purpose |
| --- | --- |
| `workspace_read_file` | Reads a file from the workspace. |
| `workspace_read_files` | Reads several files, or line ranges of them, in one call. |
| `workspace_read_tool_result` | Reads the full result of an earlier tool call. |
| `workspace_write_file` | Writes a file to the workspace. |
| `workspace_str_replace_file` | Replaces a string in a workspace file. |
| `workspace_edit_files` | Applies several writes and replacements in one call, and reports each result. |
| `workspace_append_file` | Appends content to a workspace file. |
| `workspace_list_files` | Lists the files in the workspace. |
| `workspace_file_stat` | Returns metadata for a workspace file. |
| `workspace_mkdir` | Creates a directory in the workspace. |
| `workspace_delete_file` | Deletes a file from the workspace. |
| `workspace_copy_file` | Copies a file in the workspace. |
| `workspace_move_file` | Moves a file in the workspace. |
| `workspace_rmdir` | Removes a directory from the workspace. |
| `workspace_execute_command` | Runs a shell command in the sandbox. |
| `workspace_list_processes` | Lists the processes that run in the sandbox. |
| `workspace_kill_process` | Stops a process in the sandbox. |

### `import_files`

- Purpose: Copies conversation files by fileId into `inputs/` of the workspace. The tool checks that the thread can read each file. Paths must stay in `inputs/`. One call copies up to `N8N_AGENTS_FILES_MAX_IMPORT_MB`. The result lists each copy under `imported`, with `fileId`, `fileName`, `mimeType`, `sizeBytes` and `path`. The list is not named `files`, because the chat shows the `files` of a tool result as new files.
- Attach condition: The same as the workspace tools, and the instance flag `137_agent_sandbox_files` is on. The runtime attaches it next to them, and adds the instructions about `outputs/`, `sandbox:<path>` references and `import_files` to the workspace instructions.
- Source: [`tools/import-files.tool.ts`](./tools/import-files.tool.ts).

### Sandbox output files

Files in `outputs/` become conversation files with source `sandbox`. A turn that used a workspace tool stores the new files when it ends, and a sub-agent stores them before it returns its files. Where a tool takes a fileId, the model can also give `sandbox:<path>` to store one file of `outputs/` at once. When the instance flag `137_agent_sandbox_files` is off, n8n stores no sandbox files and rejects `sandbox:<path>`. Source: [`agent-sandbox-files.service.ts`](./agent-sandbox-files.service.ts).

### Knowledge retrieval tools

- Purpose: `find_file` finds uploaded knowledge files by filename pattern. `search_text` searches the file contents with a regex. `read_file` reads one file. The files are the files of the agent and, while knowledge collections are on, the files of the collections that the agent uses: a file of a collection has the `file` value `<collection>/<name>`, and `find_file` lists the collections with their name and description.
- Attach condition: The sandbox is on, the `knowledge` module is active (`KnowledgeAvailabilityService` in the knowledge module answers this), the agent is not an inline agent, and the agent has knowledge: files of its own, or a collection it can search (`KnowledgeRetrievalService.hasFiles`). The descriptions tell the model about collections only while collections are on (`KnowledgeAvailabilityService.isCollectionsEnabled()`, read once when the tools are attached). A runtime is cached, so a change to the collections of an agent must clear its runtimes (`AgentRuntimeCacheService.clearRuntimes`), as an upload to the agent does. The add and remove routes clear it, and a collection delete or move does through the `knowledge-collection-removed-from-agents` event, which `AgentKnowledgeChangeListener` handles. A file change in a collection does not: the files are read on every call.
- Files: A user uploads them through the knowledge routes. The eval restore attaches seeded text files through `AgentKnowledgeService.uploadTextFiles`, with the same checks and storage. `find_file` reads the file list from the database. `search_text` and `read_file` sync the sandbox copy before they run, so the first call after an upload sees the new files.
- Storage limit: In a draft run (test chat), each call first asks `KnowledgeStorageUsageService.getOverLimitMessage`. While the agent is over its storage limit (its own files plus its collections), the call returns that message as an error with `errorType: 'KnowledgeUnavailable'` and does no search, read or sandbox sync. The check runs at each call, not when the tools are attached, so a cached draft runtime recovers as soon as the user removes files or collections. Production runs (a published agent) do not check the limit and keep their knowledge.
- Visibility: The tools stay eager while they are attached (see [Tool visibility](#tool-visibility)). The three definitions go into every model call of an agent with knowledge, so keep their descriptions short.
- Source: [`tools/knowledge/search-knowledge.tool.ts`](./tools/knowledge/search-knowledge.tool.ts). The tools call `KnowledgeRetrievalService` in the knowledge module with the scope of the agent. The knowledge module owns the search, the read, the sandbox copy of the files and the access check of the collections.

## Tools attached to top-level agents only

### Chat integration tools

- Purpose: For each configured chat integration, the runtime attaches a context tool and an action tool. The context tool reads message context from the platform. The action tool acts on the platform, for example to send a message. The tool names use the integration type: `<type>_context` and `<type>_action`, for example `slack_context` and `slack_action`. A second connection of the same type gets a numeric suffix. n8n Chat adds `chat_context` and `chat_action`.
- Attach condition: Top-level agent with at least one configured chat integration, or a run through n8n Chat.
- Read-only platform queries return `CONTEXT_QUERY_TIMEOUT` after 30 seconds. The agent can then explain the delay or use a more specific lookup. Cancellation stops the wait. A platform request can continue if its SDK does not support cancellation. This deadline does not apply to actions or normal replies. Slack keeps its default request timeout, retry, and rate-limit handling.
- Use `get_user` for a known platform user ID. Use `search_users` with `email` for an exact email address. Slack also recognizes an email or user ID in `query`. If Slack email lookup lacks `users:read.email`, the tool reports the missing permission. It does not scan the directory for an unavailable email field.
- Slack user and channel searches read up to five directory pages of 200 entries per call. They stop when a page has matches or the directory ends. If five pages have no matches and more remain, the tool returns `CONTEXT_SEARCH_INCOMPLETE` and `nextQuery` to continue. Only a completed search returns a successful empty list.
- Slack user and channel searches return `nextCursor` when more results remain. The cursor retains unused matches from the current page and binds the search criteria and filters. Keep the same search inputs when you continue. Use `get_channel_info` when the channel ID is known.
- Teams and Linear user searches use platform filters. They return a continuation cursor when the platform has another page.
- Actions that need approval require a short `__approvalDescription` from the model. The runtime shows this description in the request unless caller settings redact approval details, and removes it from the action inputs. Actions that do not need approval do not require this field.
- Source: [`integrations/integration-tool-factory.ts`](./integrations/integration-tool-factory.ts).

### `do_not_respond`

- Attach condition: The same top-level runtime that attaches channel tools. At least one channel must support silence. Attach the tool once, even with multiple connections.
- Visibility: The tool stays eager. It does not require tool discovery.
- Routing: Use the current turn's integration context. Reject the call if that connection does not support silence. Do not fall back to another configured connection.
- A successful call ends the turn. The existing channel reply policy still applies.
- The grouped action tool no longer exposes silence when the generic tool is attached. Saved action handlers remain available for execution and resume.
- Rich cards stay in the channel actions. Use `respond` for the current context. Use an explicit send action for another destination. Card input, approval, and interactive suspension use the existing paths.
- Each channel action tool adds a short system instruction. It names the connection tools and the declared card components. It tells the agent to search its tools for channel operations. This instruction stays visible when the action tool is deferred.
- New channels declare their supported card components and actions in `AgentChatIntegration`. The runtime uses these declarations for the capability summary. `AgentChatIntegration.conversationTools` derives silence support from `do_not_respond`.
- Source: [`integrations/conversation-tools.ts`](./integrations/conversation-tools.ts). Contract: [`AgentChatIntegration.conversationTools`](./integrations/agent-chat-integration.ts).

### `delegate_subagent`

- Purpose: Delegates a task to a configured sub-agent or to an inline copy of the agent. The input requires `subAgentId`, `taskName` and `goal`. Foreground is the default. It waits for the child result. When background tasks are on, `mode: "background"` starts a detached job and returns a receipt.
- Attach condition: Top-level agent.
- Background mode requires `AgentsConfig.backgroundTasksEnabled` and a caller that permits background tasks. The runtime omits the mode input when background tasks are off.
- Source: [`sub-agents/delegate-sub-agent-tool.ts`](./sub-agents/delegate-sub-agent-tool.ts).

### `write_todos`

- Purpose: Writes a task list for the run. The agent uses it to plan and to track progress.
- Attach condition: Top-level agent when plan tools are disabled or the caller passes `allowPlanTools: false`.
- Source: [`packages/@n8n/agents/src/runtime/tools/write-todos-tool.ts`](../../../../@n8n/agents/src/runtime/tools/write-todos-tool.ts).

### `mark_session_failed`

See the [dedicated section](#mark_session_failed-session-outcomes).

### `send_feedback`

- Purpose: Sends a short report to the n8n team when the agent is not sure how to do something, a tool or n8n behaves wrong, or n8n cannot do what the user needs. The report goes out as the `Agent sent feedback` telemetry event. Secrets and personal data are removed first. The tool sends at most three reports in one run. It uses the same input schema as the n8n Assistant tool with the same name.
- Attach condition: Top-level agent with trace collection on. `N8N_AGENTS_ALLOW_REPORTING_TRACES` must be `true`, and the owner must turn on **Collect agent traces** for the agent. The instance must also share diagnostics, because the report goes out as telemetry. The tool stays eager, because nothing makes the model search for it.
- Source: [`tools/send-feedback.tool.ts`](./tools/send-feedback.tool.ts).

## Cloud browser tools

- Purpose: Give the agent a browser in the cloud. `browser_start_session` opens a session and loads a URL. The other tools drive that session: navigation (`browser_navigate`, `browser_back`, `browser_forward`, `browser_reload`), page interaction (`browser_click`, `browser_type`, `browser_press`, `browser_hover`, `browser_drag`, `browser_select`, `browser_scroll`, `browser_dialog`, `browser_wait`) and page inspection (`browser_snapshot`, `browser_content`, `browser_console`, `browser_network`). The output of each tool is untrusted. A session belongs to the thread of the run. A thread has one session at a time.
- Attach condition: The agent is not an inline agent, and the cloud browser is available for the run. It is available when the run starts from a system agent whose `isCloudBrowserEnabled` hook returns `true` for the agent of the run, the AI gateway browser is on, and one process runs agent executions. A project agent cannot turn it on. A system agent decides for itself and for each of its sub-agents. Only `browser_start_session` stays eager, because the model must see it to know that it has a browser. The other browser tools stay deferred, and the model finds them with a tool search.
- User control: `browser_request_user_action` gives the user control of the session and suspends the run until the user gives it back, with an optional note. The user can also take control at any time. While the user has control, one browser call waits for them. Other browser calls return without running. A restart fails a run that waits for the user, because the session lived in the memory of the old process.
- Source: [`cloud-browser/cloud-browser-tools.ts`](./cloud-browser/cloud-browser-tools.ts). The toolkit tools come from `@n8n/mcp-browser`. A toolkit tool reaches the agent only when its name is in the list in that file.

## Plan tools

Attach condition: Top-level agent with `AgentsConfig.planToolsEnabled` enabled, unless the caller passes `allowPlanTools: false`.
Other top-level agents receive `write_todos`. Sub-agents receive neither tool set.

Source: [`plans/agent-plan-tools.ts`](./plans/agent-plan-tools.ts).

`create_plan` takes a complete document. `read_plan` returns the saved document and revision.
`update_plan` takes a partial `document`, `planId`, and `expectedRevision`.
Send only fields that must change. Do not resend unchanged tasks, descriptions, or dependencies.
The tool merges `items` and group `tasks` by ID. Omitted fields and items stay unchanged.
Existing items keep their order. New items append and require all creation fields with a `new:` ID.
For a child task, send its group ID and put the child update in `tasks`.
For example, a parent-run task completion needs only:

```json
{
  "planId": "<saved plan UUID>",
  "expectedRevision": 4,
  "document": {
    "items": [{ "id": "<saved task UUID>", "status": "done", "resultSummary": "Reviewed the findings." }]
  }
}
```

Use `removeItemIds` to remove pending items. An empty `items` or `tasks` list removes nothing.
A supplied `dependsOn` list replaces that item's dependencies. Use `[]` to clear it.
Set `presentation`, `presentation.detail`, `resultSummary`, or `fallbackFor` to `null` to clear it.
The service validates the complete result and saves it with its history in one transaction.
Task prerequisites and service timestamps remain protected. Titles and result summaries can change after completion.
If an update fails, correct it and retry before reporting progress. Read the plan again after a revision conflict.
`close_plan` closes the active plan without changing its document or cancelling work.

Plan format 2 gives each task one source of status:

- Parent-run tasks store their status and timestamps in the plan. Use `update_plan` for these tasks.
- Delegated tasks store one owning job ID. Register the job and bind it to the task in one transaction.
- Groups store no status or timestamps. Calculate them from their children.

A running job or an approval wait means `in_progress`. A paused job means `paused`.
A completed job means `done`. Failed and cancelled jobs keep those statuses.
A Continue capacity reservation remains `paused` until the job resumes.
Nested jobs can inherit a task reference. They do not control the task status.

Group status uses this priority: `in_progress`, `paused`, `pending`, `failed`, `cancelled`, then `done`.
An empty group stays `pending`. Successful fallbacks replace their original tasks in this calculation.
The same calculation supplies plan reads, dependency checks, delegation checks, and Continue selection.
Job states load in one batch. Job transitions do not change the plan revision or history.
Keep linked job records while the plan exists.

The parent can edit titles and result summaries. It cannot override a delegated task status.
Create a new task for further delegated work. A manual task can move from `done` to `in_progress`
only if no task that depends on it has started.

Snapshots report `finishedAt` when all leaves have a final status.
The current-plan GET route is authoritative. Chat history cannot restore a deleted plan card.
Refresh the card on conversation load, job updates, plan-tool completion, and reconnection.
Job transitions can change a snapshot without changing its revision.

### Development data reset

`ResetAgentPlansForJobStatus1793353273511` is irreversible. It removes format 1 plans and their history.
It clears their job links and obsolete plan references in Stop records and checkpoint resume metadata.
It preserves chat messages, executions, background jobs, job outcomes, and unrelated checkpoint data.
It does not convert old plans. New plans use format 2, including plans in existing conversations.
Use a coordinated restart for this development upgrade. Restart completion remains best effort.

## `background_jobs`

Attach condition: Top-level agent and background tasks on. Background tasks are on when `AgentsConfig.backgroundTasksEnabled` is set and the caller does not pass `allowBackgroundTasks: false`. Scheduled and manually started task runs pass `false`. Human-in-the-loop resume support does not change this condition. It only controls whether workflow tools move waiting workflows to the background.

Source: [`background/background-job-tools.ts`](./background/background-job-tools.ts).

One tool covers all background job operations. The `action` input selects the operation:

| Action | Purpose |
| --- | --- |
| `check` | Lists the background jobs of the conversation with their status, results and output files. `jobIds` limits the list. |
| `cancel` | Cancels a running background job. `jobId` is required. |
| `resume` | Resumes selected stopped plan tasks, or the latest stop group outside a plan. |

Do not add a separate tool for a new background job operation. Add an action to this tool.

Use `delegate_subagent` with `mode: "background"` to start a background sub-agent.
Pass `planTask: { planId, planTaskId }` for work in an active plan. This applies to every run that has the plan tools.
The host checks the leaf task and its prerequisites before dispatch.
Children inherit this link from host metadata. They cannot change it through tool input.
Waiting workflow jobs retain the same link. Foreground workflows do not get background job rows.

To continue a plan, call `background_jobs` with `action: "resume"` and `planId`.
Pass `planTaskIds` to continue only those tasks. A group selects its unfinished children.
An empty `planTaskIds` list is invalid. Omit it to select the whole plan.
The tool does not resume prerequisites or approve pending tools.
It reports blocked tasks, failed resumes, and workflows that need a new execution.
Stop sets unfinished parent-run tasks to `paused`. Continue restores selected tasks to `pending`
or `in_progress`, based on whether they had started. Unstarted parent-run tasks can return to `pending`
while prerequisites remain unfinished. Continue does not dispatch them. Paused jobs with unfinished prerequisites stay paused.
Delegated tasks follow their jobs. A paused sub-agent resumes the same job.
A cancelled workflow needs a new task and job. Use `fallbackFor` when it replaces cancelled work.

A new user turn admits chat work. It does not resume stopped tasks.
New plan tasks can run while older tasks remain stopped.
A completed background job makes its task Done without a separate result approval.
The parent still needs explicit updates for work it performs itself, including comparisons and recommendations.

## `wakeup_timers`

Attach condition: Top-level agent and background tasks on (same condition as `background_jobs`).

Source: [`scheduling/wakeup-timer-tools.ts`](./scheduling/wakeup-timer-tools.ts).

One tool schedules, lists, and cancels ephemeral future wakeups for a persisted conversation session. The `action` input selects the operation:

| Action | Purpose |
| --- | --- |
| `schedule` | Schedules a one-off wakeup after `delaySeconds` or at ISO timestamp `wakeAt` with a `reason`. `mode` is `"same_session"` (default) to resume the current conversation, or `"new_session"` to start an isolated fresh session. |
| `list` | Lists pending wakeup timers for the current session. |
| `cancel` | Cancels one pending wakeup timer by `timerId`, or all pending timers for the session with `all: true`. |

## `mark_session_failed`: session outcomes

- The agent calls this tool when it cannot complete the task. The agent passes a short reason.
- The runtime saves the reason as the execution error. The session list shows the session as an error.
- The trace does not change.
- Future session outcomes and metadata must extend this tool. In such case, renaming this tool would be okay. An example is partial success. Do not add a new tool for them.
- The tool can get a more generic name later to cover session metadata and results.
- Attach condition: Top-level agent.
- Source: [`tools/mark-session-failed.tool.ts`](./tools/mark-session-failed.tool.ts).
