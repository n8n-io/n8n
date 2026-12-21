---
name: mcp-app-builder
description: >-
  Load before you build or edit an MCP App: an interactive view inside an MCP
  client that uses tools on a custom MCP server. Not a standalone n8n App.
recommended_tool_groups:
  - custom_mcp_servers
---

# Build an MCP App

Use `custom-mcp-servers` through `call_tool`. Work on the requested project and
server. Use `list` and `get` first. Create a server only if needed. Do not use
`app-builder`, an MCP Server Trigger, or a separate web host.

## Plan the tools first

1. Identify the data to show on open and the action for each control. Reuse
   suitable server tools. Explain each new tool, what it reads or changes, and
   which credential or resource it uses. Get approval before adding tools.
2. Use ordinary server tools: `add-node-tool`, `add-tools` for workflows, or
   `add-agent-tool`. Fix the resource, operation, credentials and limits on
   the server. Expose only the necessary arguments. Validate them in the tool.
   A write needs a clear user action. Do not write on load.
3. Run `get` again. Use `tools[].id` in the three lists below, not a node name,
   workflow ID, or tool name. Do not bind skills. Use the exact `toolName` for
   calls and samples. Update both if a tool name changes.

| Field | Who sees the tool |
| --- | --- |
| `entryToolIds` | Model and apps. Each entry opens this view. Include at least one. |
| `appOnlyToolIds` | Apps only, not the model. |
| `sharedToolIds` | Model and apps. Does not open a view. |
| None of these lists on any app | Model only. |

Visibility applies to the whole server. All its apps can see app-visible tools.
This is not authorization. Do not put a tool in conflicting roles. Removing
an app does not remove its tools. Check which tools would become model-only.

## Example: show tasks from a Data Table

Use a Data Table node tool for **Get rows** on a fixed project table, with a
small limit. Use `search_nodes` (scope `agent_tool`) and `get_node_types` for
its exact parameters. Or add a workflow tool: When Executed by Another Workflow
→ Data Table (Get rows) → Edit Fields (return only `title` and `status`).
Use `list_tasks` for the initial rows. For a filter button, add `filter_tasks`
with one string input `status` and a fixed equality filter on that column.
Confirm the real input and result shapes. The UI never calls a Data Table API.

Use this body fragment as `html` (at most 100,000 characters). Use inline
styles and scripts only. No network requests, external assets, imports or
secrets. n8n supplies `window.mcpApp`. Both `onResult` on initial load and
`callTool` return the full tool result to your code. Treat data as text.

```html
<style>pre { white-space: pre-wrap; }</style>
<button id="open">Show open tasks</button>
<pre id="tasks" aria-live="polite">Loading…</pre>
<script>
  const output = document.querySelector('#tasks');
  function render(result) {
    const rows = result.structuredContent?.data;
    output.textContent = result.isError || !Array.isArray(rows)
      ? 'Cannot load tasks.'
      : rows.map(row => `${row.title} — ${row.status}`).join('\n') || 'No tasks.';
  }
  window.mcpApp.onResult(render);
  document.querySelector('#open').onclick = async () => {
    try {
      render(await window.mcpApp.callTool('filter_tasks', { status: 'open' }));
    } catch {
      output.textContent = 'Cannot load tasks.';
    }
  };
</script>
```

To create the app, send `update` with `serverId`, `projectId` and `app`. Replace
the placeholders below. Keep the app ID stable (a lowercase slug of 1–64
characters). n8n keeps the other apps of the server.

## Sample data for the preview

The user reviews the app in a preview in n8n, next to this chat. The preview
runs no tool. Each call gets the sample of that tool, so **always** send
`samples` with the app:

- Key `samples` by tool name. Each value is the `structuredContent` of a
  result, not the entire tool result. Use the real result shape of the tool.
- n8n refuses an app without a sample for each entry tool. Add a sample for
  each tool that the app calls. Without it, that control shows an error in the
  preview.
- Use fictional data that looks real: some rows with different values, so the
  user sees each state of the view. Do not copy real records.
- The user can edit the samples on the app page. Send only the sample of the
  tool that changes. n8n keeps the other samples.
- If the user asks for other preview data, send only `samples`.

```json
{
  "id": "tasks",
  "name": "Tasks",
  "html": "<replace with the fragment above>",
  "entryToolIds": ["<list_tasks tool ID>"],
  "appOnlyToolIds": ["<filter_tasks tool ID>"],
  "sharedToolIds": [],
  "samples": {
    "list_tasks": { "data": [{ "title": "Review plan", "status": "open" }] },
    "filter_tasks": { "data": [{ "title": "Review plan", "status": "open" }] }
  }
}
```

## Change an app

Send only what changes. n8n keeps the other fields and the other apps. Do not
send the full `html` again for an edit.

1. `get` gives `server.apps` without their HTML and samples. Run `get` with
   `appId` to read one app as `app`.
2. Send `update` with `app`: the `id` and only the fields that change.
   - `htmlEdits`: each entry replaces `oldString` with `newString`. Copy
     `oldString` from the HTML that you read, with enough text around it to
     occur one time. Use `replaceAll` to replace each occurrence.
   - `name`, `entryToolIds`, `appOnlyToolIds`, `sharedToolIds`: the new value.
   - `samples`: the tools whose sample changes. `null` removes a sample.
   - `remove: true` removes the app. Its tools stay on the server.
3. If n8n refuses an edit, read the app again and correct the edit.

```json
{
  "id": "tasks",
  "htmlEdits": [
    { "oldString": "pre { white-space: pre-wrap; }", "newString": "pre { white-space: pre-wrap; color: #e99a44; }" }
  ]
}
```

The HTML and samples that you read show `[base64 <id>, <n> characters omitted]`
for each inline image or font. In `html`, `htmlEdits` and `samples`, copy a
placeholder as it is: n8n puts the data back. Thus an app with inline images
needs no rebuild and no manual edit by the user.

After each app update, tell the user in one sentence what changed and to look
at the preview. Do not list the tools again when their lists did not change.

## Review before publication

Run `get`. Show the user **every** tool, including generated and app-only tools,
its purpose, and its visibility. Explain `server.changeset.capabilities` and
`appChanges` by name, including visibility before and after. Review blockers,
samples, and the Test URL (`server.previewUrl`) in a client that supports MCP
Apps. Warn that real tool calls can change data. Stop at the draft. Publish
only on request with separate approval for the reviewed version.
