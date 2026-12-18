---
name: mining-sources
description: >-
  Load during automation mining to read Slack, Gmail or Notion with read_node,
  page through a window, and tell whether a person, a bot, an app or a workflow
  made each record.
---

# Mining sources

How to read each tool with `read_node`, how to page, and how to tell who made
a record. Call `get_node_types` for each node first, as for any node you
configure. `read_node` runs only reads on a fixed list, and only when the
parameters name both `resource` and `operation`: the defaults of these nodes
write, so a missing one is refused.

## How much one read shows, and how to page

- A result shows whole items, up to about 50,000 characters of compact JSON.
  Above that it says "showing X of Y items", and the rest is gone: the run is
  deleted after it returns.
- So page by time, not by cursor: read again with a narrower window (Slack
  `oldest` and `latest`, a Gmail `after:` and `before:` query, a Notion filter
  on last edited time) until each result shows all its items.
- One item bigger than the limit shows nothing. Use a lighter operation for it
  (a thread list before a thread, simplified output) and say what you skipped.
- Rough sizes: a raw Slack message 1 to 1.5 KB; a simplified Gmail message
  about 1 KB; a Gmail thread in a list about 250 bytes.

## Who made it: the order of checks

For every record that might count as human work:

1. **The record's own maker fields** (below, per tool). A bot ID, an app ID, a
   bot user, or an automated-mail header means a machine made it.
2. **The user's own workflows.** If `list_workflows` shows a workflow that
   writes to this channel, page, database or mailbox, read it with
   `get_workflow_as_code` and compare its output with the record: same
   channel, same shape, same time of day. A match means the user's workflow
   made it, even when the record shows the user's name.
3. **The shape over time.** Posts at the same minute every day, or identical
   structure every time, point to a schedule. This alone is a hint, never
   proof: write the maker as unknown and say why.

Write the maker on every ledger line: `person`, `bot: <name>`,
`app: <name or ID>`, `workflow: <workflow name>`, or `unknown`.

## Slack

- **Read:** `channel` → `history` for each chosen channel in the window, with a
  small limit; `channel` → `replies` for the threads you open; `channel` →
  `getAll` to list channels; `message` → `search` for the user's own messages
  (`from:` the user) when ranking channels.
- **Unit:** the thread, keyed by the root message's `ts`.
- **Maker fields:** history and replies return the raw message.
  - `bot_id`, `bot_profile`, or `subtype: bot_message` → a bot.
  - `app_id` on a message that also has a `user` → an app or workflow posting
    as that person, for example an n8n Slack node with a user token. Look for
    a matching workflow in the user's own list.
  - A `user` with no `bot_id` and no `app_id` → a person typed it.
- **Search hides bots** unless its Include Bots option is on, and its results
  are not raw messages: they may lack `bot_id` and `app_id`. Use search to find
  and rank, then check the maker in history or replies.
- **Cost:** open replies only for threads the user posted in or with three or
  more replies, as SKILL.md step 3 says.

## Gmail

- **Read:** `thread` → `getAll` with a search query, for example
  `newer_than:30d -in:drafts -in:spam -in:trash (in:sent OR to:me)`, to list
  conversations cheaply; then `thread` → `get` with simplified output on for
  each conversation you open. Never turn simplified output off: one raw email
  is larger than the limit and shows nothing.
- **Unit:** the conversation (thread ID).
- **Maker fields:** the simplified output keeps only From, To, Cc, Bcc and
  Subject. When the maker matters, read the headers with the HTTP Request node
  and the user's Gmail credential (`authentication: predefinedCredentialType`),
  a GET to
  `https://gmail.googleapis.com/gmail/v1/users/me/messages/<id>?format=metadata&metadataHeaders=From&metadataHeaders=Date&metadataHeaders=Auto-Submitted&metadataHeaders=List-Id&metadataHeaders=Precedence`.
  `Auto-Submitted` other than `no`, a `List-Id`, `Precedence: bulk`, or a
  no-reply sender → automated mail. In the user's sent mail, a message sent by
  one of their workflows often has a fixed subject; check the workflow list.

## Notion

- **Read:** `databasePage` → `getAll` (with a filter on last edited time) for
  databases; `block` → `getAll` for a page's content; `page` → `search` to
  find pages by name. The default node version is 3.
- **Unit:** the database page, or one dated section of a long running page
  (a daily log or weekly notes page). Split long pages by date; read the
  sections in the window, not the whole history.
- **Maker fields:** turn simplified output off (`simple: false`) when the
  maker matters; the simplified output drops `created_by` and
  `last_edited_by`. Each is a user object; a user of type `bot` is an
  integration. A page a bot created and a person later edited holds two
  records: the bot's part is context, the person's edit may be the task.
- **Access:** a Notion integration sees only the pages shared with it. A page
  the user names but the read cannot find is not shared with the
  integration; say so and say how to share it.

## Other connected tools

A trail may point at a tool beyond these three, such as Linear or Google
Drive. `read_node` does not run those nodes. Name the trail in the report and
in coverage, with what reading it would settle; do not read it with
`execute_node`.
