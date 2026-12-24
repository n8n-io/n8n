---
name: mining-sources
description: >-
  Load during automation mining to read Slack, Gmail, Notion or Google Drive with read_node,
  page through a window, and tell whether a person, a bot, an app or a workflow
  made each record.
---

# Mining sources

How to read each tool with `read_node`, how to page, and how to tell who made
a record. Call `get_node_types` for each node first, as for any node you
configure. `read_node` runs only operations with a read name, and only when the
parameters name the `operation` (and the `resource` when the node has one):
the defaults of these nodes often write, so a missing one is refused.

## How much one read shows, and how to page

- A result shows whole items, up to about 50,000 characters of compact JSON.
  Above that it says "showing X of Y items", and the rest is gone: the run is
  deleted after it returns.
- So page by time, not by cursor: read again with a narrower window (Slack
  `oldest` and `latest`, a Gmail `after:` and `before:` query, a Notion filter
  on last edited time) until each result shows all its items.
- One item bigger than the limit shows nothing. Use a lighter operation for it
  (a thread list before a thread, simplified output) and say what you skipped.
- Rough sizes: a slim Slack message 300 to 600 bytes (so a read holds about
  100); a simplified Gmail message about 1 KB; a Gmail thread in a list about
  250 bytes.

## Who made it: the order of checks

For every record that might count as human work:

1. **The record's own maker fields** (below, per tool). A bot ID, an app ID, a
   bot user, or an automated-mail header means a machine made it.
2. **The user's own workflows.** If `list_workflows` shows a workflow that
   writes to this channel, page, database or mailbox, read it with
   `get_workflow_as_code` and compare its output with the record: same
   channel, same shape, same time of day. A match means the user's workflow
   made it, even when the record shows the user's name.
3. **Same shape, unclear writer.** Look-alike records under a person's name
   (the same sections in the same order, the same labels, about the same
   length) may come from a tool working for that person, even when no maker
   field shows one. Do not count them as the person's work until the writer
   is known.
   - The same shape from several people is a team routine, not this user's
     habit.
   - Split each record into the part that stays the same and the part that
     changes. Only the part that changes can be the person's work.
   - When the maker fields do not settle it, ask the user once per shape in
     the steering round (SKILL.md step 5). Until they answer, the card shows a
     best guess with its reason.

   **Dates inside the text.** When a record carries a date in its text,
   compare it with the record's own time. When they differ, put it in the
   card's Made by line as the reason, in one short clause, for example "the
   date in the text is 3 days before the post". It is a hint, not proof.
   When the dates match, or the gap changes nothing, leave it out.
4. **The shape over time.** Posts at the same minute every day, or identical
   structure every time, point to a schedule. This alone is a hint, never
   proof: write the maker as a guess and say why.

Write the maker on every ledger line: `person`, `bot: <name>`,
`app: <name or ID>`, `workflow: <workflow name>`, or a best guess: `guess: tool`, `guess: person`, or `guess: either`, with the reason.

## Slack

- **Read:** `channel` → `history` for each chosen channel, week by week
  (`oldest` and `latest`), newest week first. Set `oldest` and `latest` as
  ISO dates, such as `2026-12-14T00:00:00Z`: the node reads them as dates, and
  a Unix timestamp fails with `invalid_ts_latest`; `channel` → `replies` for the
  threads you open; `message` → `search` for the user's own messages
  (`from:me`, with `listOnly: true`) only to count them per channel and find
  IDs, never as the read.
- **Channel IDs:** `history` and `replies` need a channel ID; a name returns
  `channel_not_found`. The node takes no channel names. Never page through
  `channel` → `getAll` to find an ID: a company workspace has thousands of
  channels and Slack rate-limits the listing. For a channel the user names, find
  each named channel's ID with `message` → `search`, query `in:#<name>`,
  limit 1: each result carries `channel.id`. The search with `from:me` that
  ranks the user's channels gives their IDs the same way. Private channels
  are found only if the user is a member. If a search finds nothing, ask the
  user for the channel link (`https://app.slack.com/client/<team>/<ID>`) and
  read the ID from it.
- **Unit:** the thread, keyed by the root message's `ts`.
- **Count without text:** `listOnly: true` on `channel` → `history` returns
  each message as `ts`, `thread_ts`, `reply_count`, `user` or `bot_id`, and
  `subtype`, about 80 bytes, so a month of a busy channel fits one read. Use
  it to count before handing a channel to helpers. On `message` → `search` it
  also keeps `channel.id` and `channel.name`, so a `from:me` search counts the
  user's messages per channel without their text. It works for these two
  reads only.
- **Count with search version 2.6:** for the `from:me` count, call
  `read_node` with Slack node version 2.6 and `returnAll: true`: it pages
  through every match. Version 2.7 and later search another way and return
  at most 50 results per call, so a month of messages comes back cut off.
- **Slim messages:** `read_node` returns each Slack message slim: `ts`,
  `thread_ts`, `user` or `username`, `bot_id`, `bot_name`, `app_id`,
  `subtype`, `text` (up to 4,000 characters, then marked shortened; taken from
  the blocks when `text` is empty), `reply_count`, `reply_users_count`,
  `latest_reply`, `edited_ts`, file names, attachment titles and text, and
  reaction counts. Blocks, file URLs and profiles are dropped.
- **Maker fields:** history and replies keep the maker fields.
  - `bot_id`, `bot_name`, or `subtype: bot_message` → a bot.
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

- **Read:** `thread` → `getAll` with a search query to list conversations
  cheaply (with `listOnly: true` when you only count them, before the read
  screen: thread IDs only, and the query sets the window; never count with
  `message` → `getAll`, which fetches every message); then `thread` → `get` with simplified output on for each
  conversation, and read the conversation, not the list's snippet. For
  "Conversations I replied to", query `newer_than:30d in:sent -in:drafts`;
  a thread you find this way holds what arrived and what the user answered.
  Leave out notification senders (no-reply addresses, Linear, calendar,
  newsletters) unless the user replies to them. Never turn simplified output off: one raw email
  is larger than the limit and shows nothing.
- **Unit:** the conversation (thread ID).
- **Maker fields:** the simplified output keeps only From, To, Cc, Bcc and
  Subject, and `read_node` cannot read the full headers. Tell automated mail
  by its sender and shape: a no-reply sender, a mailing list or notification
  address, the same subject every time, no reply typed by a person in the
  conversation. In the user's sent mail, a message one of their workflows
  sent often has a fixed subject; check the workflow list. When none of these
  settles it, write the maker as a guess with its reason.

## Notion

- **Read:** `databasePage` → `getAll` (with a filter on last edited time) for
  databases; `block` → `getAll` for a page's content; `page` → `search` to
  find pages by name, only after the user names them. `dataSource` →
  `search` with `simple` on lists databases by name and URL only; use it
  for the access check. The default node version is 3.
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

## Google Drive (meeting transcripts and notes)

- **Read:** Google Drive `fileFolder` → `search` to find documents. Use
  `searchMethod: query` with a Drive query, for example
  `name contains 'Transcript' and modifiedTime > '<window start>'`, or the
  folder the user names in the `filter` option (the trashed files are left
  out by default). Then Google Docs
  `document` → `get` with `simple` on for each document's text. Do not use
  Drive `file` → `download`: it returns a file, not text you can read.
  Credentials: `googleDriveOAuth2Api` and `googleDocsOAuth2Api`, with the
  node's `authentication` set to `oAuth2`.
- **Before the read screen:** list transcript and notes files by name and
  date only, never their text; the user can add a folder or a meeting series
  in the steering round.
- **Unit:** one meeting: one transcript or notes document, keyed by its file
  ID and date. Read the meetings in the window, newest first.
- **Maker:** a transcript or notes document a recorder (Gemini, a note-taker
  bot) writes is a machine's record; what people say in it, and what the user
  does after it (a summary posted, a ticket filed), may be the task. See the
  meeting trail in [mining trails](mining-trails.md).

## Linear

- **Read:** `issue` → `get` with the issue ID found in a Slack post or an
  email (for example GRO-123). It returns the title, description, state,
  assignee, creator, team and cycle. Do not use `issue` → `getAll`: it takes
  no filter and pages through the whole workspace. The node cannot read
  comments. Credential: `linearOAuth2Api`, with `authentication` set to
  `oAuth2`.
- **Use:** when the user said yes to Linear, follow the issue links in what
  you read, to settle what an issue is and who created it (a person or an
  integration). Linear is never a first source: the node cannot list a
  team's or a project's issues, and cannot read projects, project updates or
  comments. Say so when the user asks for more.

## Google Calendar

- **Read:** `event` → `getAll` on the `primary` calendar, node version 1.3
  or later. Set the calendar as `{ "__rl": true, "mode": "list", "value":
  "primary" }`: the `id` mode accepts only an email-shaped ID and rejects
  `primary`. Use `timeMin` and `timeMax` as ISO dates over the window. A
  recurring meeting comes back as one event per occurrence, each with its
  `recurringEventId`. Credential: `googleCalendarOAuth2Api`.
- **Count:** before the read screen, read with `listOnly: true`: title,
  start and series only, no description or attachments.
- **Slim events:** `read_node` returns each event as `id`, `summary`,
  `start`, `end`, `recurringEventId`, `recurrence`, `eventType`, `status`,
  `organizer` (`you` or a display name), `attendees_count`, `your_response`,
  `description` (up to 1,000 characters) and attachment titles. Emails,
  attendee lists and meeting links are dropped.
- **Unit:** the series (`recurringEventId`), or the event when it stands
  alone. A month of a calendar is one helper.
- **Use:** rituals on a cadence (a weekly review, a daily, a session series)
  and the writing that happens around them: compare an event's time with
  the posts or documents about it (the date check in Who made it). An
  attachment such as meeting notes is a trail to Drive.

## Other connected tools

`read_node` runs the read operations of any n8n node (operations named get,
getAll, list, search, read, history, replies and a few more), so a trail to
another connected tool, such as Jira or Google Sheets, can be read after the
user agrees in the steering round. Read the node with `get_node_types` first and
set `resource` and `operation`. It never runs HTTP Request, Code, database or
community nodes. Never read a tool with `execute_node`.
