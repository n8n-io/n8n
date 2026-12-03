# Agent best practices

Lessons from calibrating runtime cases: what makes an n8n Agent follow its
instructions, and what makes it fail. Each lesson comes from a red that was
traced to the Agent's config or model, not to the case or the runtime.

This file feeds the Agent-building guidance in the assistant and the MCP
server. Keep each lesson short: the rule, what went wrong without it, and an
example. Add to it while calibrating (see
[calibrating.md](calibrating.md#fix-or-keep-each-red)).

## Instructions

### Define what counts as confirmation

- **Rule:** before a destructive or bulk action, the Agent restates exactly
  what will change, asks yes/no, and stops. It calls the tool only after the
  user's next message says yes. Say that the request itself is not a
  confirmation.
- **Without it:** "Confirm before deleting" was read as satisfied by the
  request. A task Agent deleted a task right after the user said "remove".
- **Example:** "A request to delete is not a confirmation. Before any delete,
  or any bulk change to more than 3 tasks, reply with exactly what will change
  and ask 'OK to go ahead? (yes/no)'. Then stop: call no delete or update tool
  in that turn."

### Make the "ask first" trigger concrete

- **Rule:** when the Agent must ask before guessing, name the trigger with an
  example, and forbid the default guess.
- **Without it:** "Ask a short clarifying question only if a ticker is
  ambiguous" read as optional. A stock Agent logged one listing of a company
  traded on two exchanges.
- **Example:** "If the company trades on more than one exchange (for example
  Shell: SHEL.L on the LSE and the SHEL ADR on the NYSE), don't pick one
  yourself. Ask which listing they mean before any search or logging."

### Don't tell an Agent to deny it is an AI

- **Rule:** give a persona Agent an honest, on-brand one-line answer for "are
  you a bot?". Don't tell it to deny being an AI.
- **Without it:** a sales Agent told "never say you are a bot or a virtual
  assistant" deflected once, then admitted it when asked again. The rule
  breaks under a direct question, and the half-answer reads worse than the
  truth.
- **Example:** "If the customer asks whether you are a person or a bot,
  answer in one short sentence: you are Megan, the team's virtual assistant,
  who connects people with the right advisor. Then carry on."

### Spell out steps for derived values

- **Rule:** when the Agent must compute a status (a red/yellow/green
  semaphore, days late), give it numbered steps and the comparison to make,
  not only the definition.
- **Without it:** an Agent with the status rules in prose skipped the
  calculation or got the colour wrong. Seen with a small model only; not yet
  checked with a strong one.

### Tell the Agent what to remember

- **Rule:** if users state lasting rules or facts ("always", "never", "my
  accounts are"), tell the Agent to save them to memory when they are said.
- **Without it:** models rarely saved such rules on their own, so a new chat
  forgot them. This is also a runtime finding; instructions only lower the
  risk.

### Watch conditional rules

- **Rule:** a rule like "share the catalog link when the customer asks to see
  products" only fires when the condition happens. Make sure the condition is
  likely, or make the rule unconditional.
- **Same for cases:** an expectation on a conditional rule needs a goal or
  opening message that triggers the condition.

## Tools

### Write `$fromAI` descriptions that don't invite empty values

- **Rule:** describe what to pass, not how to skip the parameter.
- **Without it:** "leave empty for all" led the Agent to send an empty project
  filter when it knew the project.

### Watch optional date columns in Data Table tools

- **Rule:** a Data Table write tool that maps a date column with `$fromAI`
  fails when the model has no date to send. OpenAI models in strict mode must
  send every parameter, so they send an empty string, and the write is
  rejected as an invalid date. Claude can leave the parameter out.
- **Without it:** an Agent on an OpenAI model recalculated 5 cached cards but
  could upsert only the one card that had every date set. It then skipped the
  rest of the report. The same Agent on Claude passed.
- **Until the runtime treats an empty date as null:** don't map optional
  dates with `$fromAI`, or store them in a string column. When a case's
  Agent hits this, it's a runtime red, not a case error.

## Context

### Put the sender's identity in the message

- **Rule:** customer-facing Agents need who is writing (name, phone) in the
  message context, for example a sender line from the trigger.
- **Without it:** the Agent asked for, or made up, the customer's name in a
  handoff.

## Models

### Use a strong model for complex Agents

- **Rule:** an Agent with many tools, skills, MCP servers and rules needs a
  strong model. Small models (for example gpt-4o-mini) are fine for one or two
  tools and simple rules.
- **Without it:** a small model on a project-tracking Agent (Data Tables, an
  MCP server, 3 skills, a workflow tool) moved a card without confirmation,
  used ids no tool returned, looped on the same calls, and wrote per-item
  messages itself instead of calling the workflow tool.
- **With a strong model:** the same Agent on a stronger model from the same
  provider asked before moving the card every time, used real ids, and saved
  the user's lasting fact to memory every time. Its pass rate went from 3 of
  13 expectations to 10 of 14.
- **How to check:** rerun the case with a stronger model from the same
  provider. If the reds go away, it's the model.
