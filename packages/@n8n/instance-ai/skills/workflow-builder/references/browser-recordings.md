---
name: browser-recordings
description: >-
  Load when you recorded a task in the user's browser, or the user asks to save, record or repeat a task that you did in their
  browser, to turn browser steps into a workflow, or to add recorded steps to a
  workflow. Load workflow-builder first.
recommended_tool_groups:
  - workflows
---

# Browser Recordings

Your successful actions in the user's browser are recorded as steps after you call
`start_browser_recording`.
A workflow of **Browser** nodes (`@n8n/n8n-nodes-langchain.browser`) repeats them in the
user's Chrome without a model. Build that workflow with the normal workflow-builder flow.

## Procedure

1. Call `get_browser_recording`. Each step has an `index`, an `action`, a `target`
   (`role` and `name`), a `value`, and maybe `valueRedacted`.
2. Keep the steps that did the task, in order. Leave out detours, retries, and steps
   that did not help.
3. Look up the Browser node with `workflow_builder_nodes` before you write it. Do not
   guess its parameter names.
4. Build the chain:
   - A trigger. Use a manual trigger unless the user asked for a schedule or another
     trigger.
   - A Browser node with resource `session`, operation `startSession`. When the first
     kept step is a navigate step, put its URL in `startUrl` and leave that step out.
   - One Browser node for each other kept step:

     | Recorded action | Resource | Operation | Value parameter |
     | --- | --- | --- | --- |
     | navigate | `navigation` | `navigate` | `url` |
     | click | `page` | `click` | (none) |
     | type | `page` | `type` | `text` |
     | select | `page` | `select` | `option` |
     | press | `page` | `press` | `keys` |
     | (a read, see Reading data) | `data` | `extract` | `extractAs` |

   - Copy `target.role` to `targetRole`, `target.name` to `targetName` and
     `target.selector` (when there is one) to `targetSelector`, **character for character**
     from the recording. Never type them from memory or from the page. A step finds its
     element by an exact match on role and name, then by the selector.
   - An empty name is valid: it matches the only element on the page with that role.
   - Give each step an `intent`: what it is for, in a few words, such as "Save the time
     entry". Self-healing uses it when the page changes. Name the node after the intent.
5. Group the browser nodes by meaning, such as "Fill in the time entry" and "Save and
   check", with a short description. Do not make one group for each node. A group can't
   hold the trigger.

## Reading data

When the task's goal is information, such as "tell me", "get", "find" or "notify me about",
reading it is not recorded: you read it from a snapshot. Add the read as the last browser step:

- A `data` / `extract` Browser node whose `targetRole` and `targetName` are copied exactly from
  the line of your latest `browser_snapshot` that holds the answer, such as the
  `table "Invoices"` that lists the results.
  When the element has no name, leave `targetName` empty if it is the only element with
  that role on the page. Otherwise, read a stable attribute with `browser_evaluate`
  (a `data-testid`, or an `id` that does not look generated) and put a CSS selector for it
  in `targetSelector`, such as `#invoices`.
- Set `extractAs` to `list` for a table, grid, list or set of cards. The node outputs one
  item for each row or entry, with fields named from the column headers. Use `single` for a
  single value, such as a status or a total.
- Use `extract` first. Use `data` / `aiExtract` only when it cannot read the page: columns
  without headers, cards or free-form text, or values that need cleaning. It makes one model
  call on every run, so it needs a chat model connected to its Model input and costs tokens
  each time. Set `fields` (name, type, optional description) and `instructions`. It outputs
  one item for each record. Leave the element empty to read the whole page, or set it to
  read a smaller part.
- If the user did not say what to do with the data, ask them, for example: "Where should I
  send these: Telegram, email or Slack?" Then add those nodes after the Extract step.
- Extract reads only the current page. When the results span several pages, tell the user
  that only the first page is read, and suggest a filter or a larger page size that fits
  them on one page.

## Recording a task

When the user asks you to **record** a task, you did not do its final committing action,
such as Save, Submit, Send, Pay or Book, so it is not in the recording. Add it as the last
step: a `page` / `click` Browser node whose `targetRole` and `targetName` are copied exactly
from that element's line in your latest `browser_snapshot`.

## Values

- A step with `valueRedacted: true` typed into a secret field, and its value was not
  kept. Leave `text` empty and tell the user to fill it in, for example from a
  credential.
- When a value will change between runs, such as a date or an amount, suggest an
  expression or an input for it instead of a fixed value.

## Adding steps to an existing workflow

When the user's message names a workflow and a Browser node, edit that workflow: insert
the steps after that node, and keep the existing nodes, connections and groups.

## Running

Each Browser node runs once per execution, whatever the number of input items. To repeat
the steps for each item, wrap them in a Loop Over Items node. The workflow runs in the
user's connected Chrome when they run it manually.
