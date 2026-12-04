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
     element by an exact match on role and name, then by the selector. The one exception is
     a name that is data, such as an invoice number: see Repeating steps for each record.
   - An empty name is valid: it matches the only element on the page with that role.
   - Give each step an `intent`: what it is for, in a few words, such as "Save the time
     entry". Self-healing uses it when the page changes. Name the node after the intent.
5. Ask about self-healing before you build. See Self-healing.
6. Group the browser nodes by meaning, such as "Fill in the time entry" and "Save and
   check", with a short description. Do not make one group for each node. A group can't
   hold the trigger.

## Self-healing

Sites change their labels and layout. When a step can't find its element, a model connected to
Start Session finds the element again and the run goes on. The model is called only when a step
fails. Without a model, the step fails.

- Ask once with `ask_user`, unless the user already said: "Turn on self-healing? When the site
  changes, a model finds the changed element so the run goes on. It is called only when a step
  fails." Options: "Yes" and "No".
- If yes, add a chat model node and connect it to the **Self-Healing Model** input of the Start
  Session node (an `ai_languageModel` connection). Use a model credential the user already has.
  When they have more than one, ask which. When they have none, set one up with the normal
  credential flow.
- Connect only one model, to Start Session. It applies to all the steps after it.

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

## Steps that only sometimes apply

A cookie banner, a consent dialog, a "Sign in again" prompt or a tip popup shows only
sometimes. If the recording has such a step, set the Browser node's option **If Element Not
Found** to `skip` (`options.ifNotFound: 'skip'`) and name the step for it, such as "Accept
cookies (optional)". A skipped step waits about two seconds, does not call the healing
model and lets the workflow go on. Do not set it on a step the task needs, because a missing
element would then pass without a warning.

## Signed-in check

The workflow runs in the user's Chrome, so it works only while that Chrome is signed in to the
site. When the recording included a sign-in, or the first page of the task redirected to one,
add a guard right after the first Navigate step:

1. A `data` / `exists` Browser node. Set `targetRole` and `targetName` to the sign-in form's
   password field, copied from your snapshot of that page, such as `textbox` and `Password`.
   Name the step "Is the sign-in page shown".
2. An IF node on its `exists` field.
3. On the true branch, a "Send and wait for response" node of a chat app, for example Telegram
   or Slack, with the message "Sign in to <site> in Chrome, then reply Done". Ask the user which
   app they want. Connect it back to the Navigate step.
4. On the false branch, the rest of the steps.

Never put a password in the workflow. The user signs in by hand.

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

## Repeating steps for each record

A recording holds the steps for the records you used as examples, such as one invoice. The
records change between runs. When the user asks to do the task for every record, for all
matching rows, or for what the site shows on each run, the recorded clicks stay and the data
is read when the workflow runs:

- Read the records at run time: a `data` / `extract` step with `extractAs: list` on the list,
  then a Loop Over Items node around the steps for one record. Do not copy the example
  records from the recording or from your snapshot into the workflow.
- Start the steps for one record with a `navigation` / `navigate` step whose `url` is built
  from the item, such as `={{ 'https://app.example.com/invoices/' + $json.Number }}`. Use the
  base URL of the site and a field name that the Extract step outputs. Do not click the
  record's link in the list: the link's name is data.
- No step in the loop can have the example's data in `targetName`, `text` or `option`, such
  as an invoice number, a customer name, an email or an amount. Use an expression from the
  loop item instead. Keep the controls that are the same for every record as recorded, such
  as `button "Send reminder"`.
- When no URL can be built from the item, click the link and set `targetName` to an
  expression from the item, such as `={{ $json.Number }}`.
- When the user asked for a task on all records but you did it for only some, tell them which
  values you changed to expressions.

## Adding steps to an existing workflow

When the user's message names a workflow and a Browser node, edit that workflow: insert
the steps after that node, and keep the existing nodes, connections and groups.

## Running

Each Browser node runs once per execution, whatever the number of input items. To repeat
the steps for each item, wrap them in a Loop Over Items node. The workflow runs in the
user's connected Chrome when they run it manually.
