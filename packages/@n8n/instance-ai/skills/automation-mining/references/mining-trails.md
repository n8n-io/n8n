---
name: mining-trails
description: >-
  Load during automation mining when writing the cards, to name the trails that
  point from a source already read to a tool not yet read, and what each one
  confirms or opens.
---

# Mining trails

A trail is a specific pointer from the source you read to a tool you have not
read. It earns an ask, never an automatic read (SKILL.md step 5). The same
ask applies when the tool is not connected: name the connection it needs and
both payoffs; the user decides. An unfollowed trail is listed in coverage.

Each trail can be followed two ways:

- **Verify**: a few bounded reads that confirm or kill a card you already
  hold.
- **Verify and mine**: the same whole read the first source got, in this
  tool's own unit. New cards come from here.

Then deepen its cards before the proposals, with no second steering round.

## Bot posts and workflow output

Recurring posts signed by a bot or app, scheduled digests, a post under a
person's name that carries an app ID.

- **Points to:** the automation that made them, often one of the user's own
  workflows.
- **Verify:** which cards it already covers, and how well. Count the hand
  corrections and complaints under its output; for the user's own workflow,
  count failed runs with `list_executions`.
- **Ask:** "4 posts in this channel come from your workflow X. Reading it
  tells me whether that card is already automated."

## A document many threads point at

Three or more units link to one page, sheet or document.

- **Points to:** that document and its neighbours.
- **Verify:** is it fresh, owned, and does it hold what people asked for. If
  the answer existed and nobody found it, that can be automated; if no
  document exists, that is a gap for the report, not a proposal.
- **Ask:** "Five threads end at the same Notion page. Reading it tells me
  whether people retype what it already holds."

## Relay chain

One item carried by hand across two tools: thread into tracker, email into
sheet, call notes into a database.

- **Points to:** the second tool.
- **Verify:** count the hops and who carries them; does the item arrive
  intact; how long does it wait.
- **Ask:** "11 threads were retyped into the tracker. Reading the tracker
  tells me which fields travel and who copies them."

## Dispute on automated output

"The numbers look wrong", "the bot got it wrong", a person redoing what a
machine posted.

- **Points to:** the automation and its data source.
- **Verify:** how often the output is corrected by hand, and whether the
  fault is in the automation or its input.
- **Ask:** "6 of 14 report posts drew a correction. Reading the workflow tells
  me whether to fix the workflow or its data."

## A meeting or call recorder

Pages or messages a recorder or note-taker bot writes after each meeting.

- **Points to:** the notes database and the edits people make after the bot.
- **Verify:** which section a person edits by hand after each page appears,
  and whether it is the same section each time. The bot's text is context;
  the repeated edit may be the task.
- **Ask:** "A recorder writes each call page; you edit the Key points section
  after it. Reading the page history tells me how much of that edit repeats."
