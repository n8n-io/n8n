# Agent design language

This document defines reusable Agent interface patterns in this module. Add
patterns as the interface develops.

## Scope

- Keep Agent-specific components and behavior in this module.
- Use Design System components and CSS variables.
- Do not add or change a global Design System primitive for an Agent-only need.
- Put all user-facing text in i18n.
- Test responsive layouts at 375 by 667 pixels and in light and dark themes.

## Settings copy

- Start labels for behavior and permission settings with a verb. Describe what
  the agent does or allows: `Reply only when @mentioned`, `Require approval`,
  or `Allow messages from`.
- For a switch, describe what happens when it is on. For a selector, read the
  label with its default and its options: `Allow messages from` works with
  `Anyone`, a Slack user, or a Slack channel.
- Use a short name for a plain field, such as `Credential`. Use a question only
  when it makes a choice clearer, as in `Where can this skill be added?`.
- Keep helper text short. Explain scope, a consequence, or an exception. Do not
  repeat the label. Use the same term for the same concept across Agent surfaces.

## Breadcrumbs

Show the project icon before the project name in Agent builder and session
timeline breadcrumbs. Use the same icon as the owning project. Show the user
icon for a personal project.

Include the selected folder path for an unsaved Agent. Keep the path through
its first save. Use saved placement for saved Agents.

## Folder subtitles

Use the shared `FolderCardSubtitle` for Agent and workflow folder metadata.
Show direct resource counts, child-folder counts, Last updated, and Created in
that order. Hide zero counts. Keep timestamps visible for empty folders.
Hide Created on narrow screens. Keep count labels together when the subtitle
wraps. Show search paths on a separate line.

## Folder pagination

List folders before Agents, as workflow lists do. Use one total, page size, and
pager for both resource types. Fill the remaining page slots with Agents when a
page contains the last folders. Keep the global overview flat.

## Folder action menus

Use the shared `FolderCardActions` for workflow and Agent folder cards. Keep
the same trigger, menu width, labels, and neutral Delete treatment. Order Agent
actions as Open, Create folder inside, Create Agent inside, Favorite, Rename,
Move, and Delete. Keep unavailable actions visible and disabled. Keep Open and
Favorite available in read-only branches. Keep MCP access actions specific to
workflow folders. Create the Agent in the selected folder through the existing
Agent creation flow.

## Folder moves

Match the workflow move dialog. Name the Agent or folder in the title. Show the
current project and its icon above the shared searchable folder picker. Keep the
project fixed. Offer project root and show nested folder paths. Use `Move Agent`
or `Move folder` after Cancel. Keep the Agent modal shell and its narrow layout.
Disable the fixed project field. Focus the folder picker after its options load.

## Folder removal

Match the workflow folder confirmation. Name the folder in the title and show
its content counts. Offer relocation and archival as radio choices. Start with
neither choice selected. Show the destination picker after relocation is selected.
Require the same typed folder confirmation as workflows before archival. Keep
keyboard focus on the choices without selecting text when the dialog opens. Archival
deletes the folder tree and moves its Agents to the project root. Keep all Agent
data. Explain that users can unarchive the Agents later. Use `Delete folder` for
the confirmation action. Do not offer permanent Agent deletion in this dialog.
Keep a `Show archived agents` link in the empty state when only archived Agents remain.

## Agent card subtitles

Use a separate element for each separator between metadata fields, as workflow
cards do. Use the row gap to give each separator equal space on both sides.

## History entry points

Put `Version history` in the Agent actions menu. Put `View timeline` in the
Publish dropdown. Each action opens its tab, including when the panel is already
open. Keep history available for saved Agents during edits and with read-only access.
Hide these entry points in embedded Agent artifacts.

## Builder tabs

Show Build, Knowledge, Sessions, and Settings from the first visit to a new
Agent. Let users switch tabs before they save or configure the Agent. Keep
persistence tied to edits and actions that need a saved Agent. Keep optional
tabs under their existing feature flags.

## Configuration add actions

Show a leading `plus` icon beside empty-state configuration add labels. Use
the ghost button variant for skills, channels, schedules, and capabilities.
Keep the icon visible before hover so users can identify each action.
Use the existing icon-only add button when the row contains items.

## Narrow builder panels

Keep a chip and its adjacent add action inside the available row width. Truncate
the chip text before the action moves outside the panel.

Show session details on separate lines when the session list is narrow. Keep the
title, origin, date, token count, and actions visible without overlap.

Stack a setting label above its control when the row is narrow. Give the label
the full row width. Give a wide control, such as a model picker, the full row
width. Keep a short control at its natural width. Keep the control inside the
row. The model menu uses the control width, so the menu stays inside the editor
column.

Reduce the editor column side padding when the column is narrow.

## Builder Assistant default

Open the Assistant on each visit to an unpublished Agent when the user can edit
the Agent and Assistant setup is complete. Let users close it during the visit.
Keep the panel state when the Agent is saved or published. For published or
read-only Agents, use the saved panel preference. Apply these defaults in the
control layout. Keep the experiment layouts unchanged.

Keep a new Assistant chat local until the user sends a message. Opening the
panel must not add an empty chat to history. Resume an existing chat when one
is available. Send an opening prompt from the Agents list after the local chat
is saved. Keep manual Agent edits independent of Assistant chat persistence.

## Builder side panel widths

Start the Assistant and Preview panels at 30% of the builder container width.
Limit this default to 320–720 pixels. Use 480 pixels before measurement.
Keep saved Assistant widths and user resize choices. Double-click a resize
handle to reset its panel to the current default.
Reserve 480 pixels for the editor. When both panels are open, share the
remaining width in proportion to each panel's requested extra width above
320 pixels. Do not save automatic layout adjustments as user resize choices.

Disable Test entry points while the Assistant works. Show the same working
warning beside the Agent title, in the Triggers section, and in the task modal. Keep the action to close
an open preview available. Restore Test availability when the Assistant finishes.

## Chat-first builder

The Build/Test experiment variants use one chat area in the standalone Agents UI.
Keep the full Assistant and its Agent artifacts unchanged. Users outside the experiments keep the
current layout. Keep each chat mounted when the mode changes. Preserve each
draft, session, and active response.
Put the grouped Build/Test selector in its own row, directly above the composer.
Do not put it in the composer toolbar: the send button must fit in a 320-pixel
chat. Show the scroll-to-bottom button on the same line, centered. In a narrow
chat, move the button right only as far as it must to clear the selector. Use
wrench and flask icons. Show a purple active state in both themes. Stop the discovery
pulse after the first message. Disable the pulse for reduced motion.

In the wide variants, start chat at 65% and configuration at 35% of the
workspace beside the sidebar. Apply this ratio only to the standalone Agents UI.
Save manual resize choices as a ratio. Keep this preference separate from the
saved Assistant dock width and the previous fixed configuration width. Keep the
ratio when the window or sidebar changes size. Double-click the standalone
divider to reset to 65/35. Reserve at least 360 pixels for configuration and 320 pixels for chat.
When the ratio would break a minimum, the minimum wins.
Do not cap configuration at a fixed maximum width. Below 680 pixels of available
workspace, fill the viewport with one panel at a time, above the sidebar. Measure
the original workspace to keep this layout stable when the sidebar is open.
Close either chat to show the full-width configuration. Use Chat to reopen the
selected mode. Keep both panels mounted. Keep the mode selector row and the
composer actions inside the chat panel at narrow widths. Show the same preview disclaimer
below both composers, including empty chats. Use the same footer spacing.

Keep both composers at the same fixed height. Put the placeholder and prompt text
at the top left. Show the attachment row only when it has content. Put attached
agents and files above the text. Scroll long prompts and attachment lists inside
the composer. Use a plus icon for the Test file picker, in the same position as
the Build menu.

Keep chat width and test placement independent. The control layout keeps its
existing docks. In toggle variants, always show the selector in the standalone
builder. Test readiness does not control visibility. Disable Test when the Agent cannot run. Use the
same validation tooltip as the Test button beside the Agent title to explain the setup issues.
Show one readiness heading. Put missing instructions, model, and credential in a
bulleted list under `Add:`. Put other blockers in a bulleted list under `Fix:`.
Keep the selector visible during later Assistant work, with both modes disabled.
Do not show a link from the standalone build chat to the full Assistant.
Test links and task previews select Test. An accepted Fix with Assistant request selects Build.
Keep Test selected if the Assistant refuses the request to preserve a draft.

## Session controls

Show `Stop session` for a running session, including a child session, when the
user can access the session and execute the Agent.
Put it in the session list menu and beside Close in the session detail header.
Use a red, icon-only ghost control in the header. Match the Preview control's
size. Disable the action while the request runs. Keep the session running until
the server reports its final status. Then remove the stop icon and show
`Session stopped` in the conversation as a muted status line, below the stopped
turn. Do not show it as reply text. A chat host can replace the label. Keep the
notice after a reload. A user who talks to the Agent through a channel gets
`Session stopped` as a channel message.
Stop discards queued input, including steered messages, before it aborts the active
execution. Clear the chat queue and close its waiting connections. Keep unsent
composer drafts. Stop also cancels active background child jobs and clears suspensions for the
stopped execution. Keep checkpoints from later executions.
Wrap the header breadcrumbs and actions on narrow screens. Keep Stop and Close
inside the available width.

## Preview history

Show token usage after a model turn reports it. Hide the cost when pricing is
unavailable. Keep known token counts visible. Show a positive cost below the
display precision as `<$0.0001`. Replace live totals with saved session totals
after the execution completes. Show server-measured duration with each model
turn update and when execution ends. Hide duration until a positive server value
is available. Keep the last confirmed duration between updates. Exclude time
spent waiting for human approval. Keep progress visible in the session trace
when the Preview panel is closed.

Use the shared `ChatHistoryDropdownTrigger` in the Preview dock and the Assistant.
The shared button shows the history icon and the chat title. Click the title or
the icon to open history. Show only “Chat history” when no chat title exists. Do
not show “New session” before the Preview session starts. Truncate long titles
inside the shared button. Keep the header actions visible.
Use the `x` icon for the Preview close action, as the Assistant does.

## Session trace actions

Put the session actions menu after `Edit in builder` in the trace header.
Use the same copy-link, LangSmith export, and delete labels as Preview.
Show export only when debug export is enabled. Show delete only when the user
can update the Agent. Confirm session deletion and return to the session list.
Disable session actions until the current session loads. Disable export and
delete while their request runs.

Show `Fix with Assistant` below execution errors and expanded capability error
callouts when the user can edit the Agent and Assistant setup is complete.
Open the Agent builder with the session in the Assistant composer.

## Fix with Assistant

In the standalone Agents UI, open or reuse the Assistant in the left panel.
Keep the current Agent configuration available. Pass the relevant credential,
error, or session context and the fix prompt to that panel. Close configuration
dialogs only after the panel accepts the request. Preserve a refused request.
Show these actions only after Assistant setup is complete.

Keep the test error and its fix action inside the callout. Move the action below
the error when the row does not fit the panel. Wrap long URLs and error text.

Agent artifacts inside an Assistant chat keep the handoff in that chat.

## Setup checklist

In the setup header experiment, show `Finish setup` beside `Test Agent` in the
Agent identity header. Otherwise, keep it in the top navigation bar.
Show it after the Agent exists and the Assistant finishes building it.
Hide it when the Agent is published, including when the draft has pending changes.
Keep the checklist hidden while the Assistant builds or updates the Agent.
Use this behavior in Agent artifacts and the standalone Agent Builder.

## Item context menus

Use `AgentItemContextMenu` for removable configuration chips. It wraps the
Design System context menu and shows one destructive `Remove` action.
Keep normal-click editing and existing modal removal controls.

Collection and skill chips on the agent page, and file chips on the collection
page, use `AgentRemovableChip` instead of a context menu. It shows a round,
solid `x` button on the top-right corner of the chip on hover and keyboard
focus, and always on touch screens. The `x` removes a collection or a skill at once. On a file chip, the
`x` deletes the file and opens the file deletion confirmation first. The `x` is
not shown under edit locks and read-only access. A reader can still open the
item.

In the standalone Agent Builder, put `Activate` or `Deactivate` before `Remove`
for tools, workflow references, sub-agents, and schedules. Use `play` for
`Activate`, `timer` for `Deactivate`, and `trash-2` for `Remove`.
Put `Remove` in a separate group below a divider.
Keep these actions out of inline Agent editors and channel,
MCP, vector store, and memory menus. Schedules use this menu instead of a modal
switch. Activation edits the draft and takes effect in production after publish.

Schedules also show `Test now` with the `flask-conical` icon before
`Activate` or `Deactivate`. When `Test now` is disabled, show an `info` icon on
the item with the same tooltip as the Test button beside the Agent title.

Keep deactivated items editable and removable. Use the same reduced opacity as
a disabled Design System button. Apply it to the whole chip in both themes.
Do not show a status tag on the chip. Keep `Deactivated` in its accessible
description. Each grouped tool has its own activation action. The group menu
has no activation action. Mark the group deactivated only when all its tools
are off.

For grouped tools, put the menu on the group chip and each item in its dropdown.
Remove on the group removes all its tool references in one configuration update.
Normal click still opens the dropdown. Remove on an item removes only that
reference. Keep shared workflows and sub-agents. Schedules and channels use
their existing removal flows. Keep the managed Slack confirmation and its
external app choice.

Disable the menu under edit locks and read-only access. Check this state again
when the user selects an action. Configuration errors must not block removal
or deactivation.

## Workflows from skills

Show each workflow that an attached skill mentions in the Workflows row, after
the direct workflow tools. After the workflow name, put a small muted tag with the
`book-open` icon and the skill name. Use `From skill <name>` as its hover text and
its screen-reader text.
Let these chips use the full row width, so the tag stays readable.
Truncate the workflow name and the tag apart, so a long name does not hide
the tag. A click opens the skill. Do not give these chips a context menu: the user removes
them by detaching the skill. Show the same not published and not found notes
as on a direct workflow tool. Show a workflow that is also attached directly
only once, as the direct tool. The skill chip then names it in an
`Already attached as a tool` tooltip.

In the skill editor, the Workflows section of the file list shows a note icon
at the end of a mentioned workflow when a caller cannot run it, or when the
workflow is outside the project of the skill. The icon opens a tooltip on hover and on keyboard focus, with
one line for each note. Notes are information, not errors: they never block a
save. A workflow that is archived, deleted, or that the user cannot read has
one note only. The not found note does not say whether the workflow exists.
When an agent opens the skill, the notes that block that agent (archived, not
found, no supported trigger, not published) show behind a warning icon instead.

Only project skills can use workflows. In an instance skill, the add workflow
button stays visible but is disabled, with the note `Workflows can be added
only to skills in a project.` Typing `@` does not open the workflow list. When a saved
project skill mentions workflows, the scope menu disables the other scopes,
with a note that tells the user to remove the workflows first. The saved scope
stays enabled.

## Schedule tests

Put an icon-only ghost `flask-conical` button after each schedule chip. Use
`flask-conical` for every test action, so `play` only means `Activate`. The
button's tooltip is `Test in Preview`. The button, `Test now` in the chip menu,
and `Preview` in the schedule modal start a new Preview session. The first
message is the objective, in the format of a scheduled run. A test always uses
the saved schedule: `Preview` in the schedule modal ignores unsaved edits. A new
schedule that is not saved yet has no task to test, so its `Preview` is disabled
with the tooltip `Save the schedule to test it`. Disable these actions when the Test button
beside the Agent title is disabled, and show the same tooltip. Deactivated
schedules stay testable.

A schedule test runs once, like the scheduled run. Lock the composer of its
session, and show the notice `Schedule test: runs once, like the real schedule.`
above it until the user dismisses it. `Dismiss` hides the notice for all agents
and schedule tests for that user in this browser. It does not unlock the composer.
`Run again` starts a new test of the same schedule with its saved
objective. Disable `Run again` when the Test button beside the Agent title is
disabled, and show the same tooltip with its validation problems. Keep the
disabled button focusable, so keyboard users reach the tooltip. `Chat with the agent` starts a
new, normal Preview session. Do not offer Retry after a failed test, because a
retry is a follow-up message. `Run again` repeats the test. Keep Stop
available while the test runs. Keep inline approval cards. The server marks the
session as a schedule test and refuses new messages, so the lock stays after a
reload and when the user opens the session from Preview history.

## Modal patterns

### Fixed mode choices

Use `N8nSwitch` for two fixed options in an Agent modal. Show both option labels
beside the switch. The left option is off and the right option is on. Keep the
selected mode clear. Use `N8nSegmentControl` for three fixed options.
Use selects for longer lists and dynamic resources, regardless of result count.

### Pill fields

Use `AgentPillField` for named selections in tool and review modals. Keep the
label inside the border on the left. Use the same medium label size as modal fields. Put an optional subtitle below
the label with the section subtitle size and colour. Align the selected pills to the right when the field renders its own label.
Keep a ghost plus button at the far right. Centre labels vertically beside their controls, including when pills wrap. Centre the plus
vertically with the pills. Use the large border radius and
standard spacing tokens. Let pills wrap without clipping their shadows or controls.
Truncate long names and keep their full name in the title. Keep the removable pill end padding compact; the remove button already supplies its hit area.

The plus opens the options menu directly. Do not nest a select or input inside it. Exclude selected items. Show the item's icon
and name in the menu and pill. The remove button detaches only that item.
Keep selection order. Disable adding, editing, and removing under edit locks.
Label the approval attachment field Which tools require this. Show it when the Agent has attached tools or MCP servers. When the surrounding row supplies the label, show the pills in the full-width area below it. Keep changes local until Save.

### Channel behavior settings

Put optional channel behavior controls in the channel edit view after setup.
Use a Settings Row with a labeled control and a short description of its scope.
Use `AgentFormSettingRow` for channel switches. Align labels with the form
fields and switches with the right edge. Keep descriptions visible when they
wrap. Use the same row for reply controls, approvals, and managed app behavior.
Keep changes local until Save. Cancel and Close discard them. Show the same
behavior controls for managed and manual connections.

Group related controls in labeled Settings Row Groups, as Slack and WhatsApp do.
Put reply controls in Conversations and approval controls in Agent permissions. Keep
the credential selector outside these groups. Use inset dividers between rows.
Keep each control on the right and its full description on the left. Keep the
approval action selector inside its setting row.
For Slack chat access, use one full-width field below the label and description.
Use the same medium, filterable `N8nSelect` as the approval action selector.
Show `Anyone` only as the placeholder. Load the first page when the picker opens.
For chat access and approvals, list only channels the connected Slack bot has joined.
Keep loaded channels and users in memory until the user leaves Agents or reloads.
Filter loaded results as the user types. Offer Load more when unread pages remain,
even when the loaded pages have no matches. Show selections as removable pills.
Keep it open when users select a result. Return to `Anyone` when the user removes
the last pill. Show Slack rate limits separately from access errors.
Keep Retry visible below the results. Use full-width dividers between permission
rows, but not between the picker and its pills.
When channel approval is on, show a full-width action picker directly below
Actions that need approval. Do not show a mode picker or helper text for this
field. Show saved approval for all actions as a selection of every action.

### Form spacing

Use `--spacing--md` as the gap between independent fields and settings in flat
Agent forms. The parent owns this gap. Fields and settings must not add outer
vertical padding, margins, or a minimum row height. Keep label and description
spacing inside the field. Use `AgentFormSettingRow` for inline controls in
channel and tool forms. It grows with the text and control content.
Keep grouped settings surfaces, such as expandable Teams availability, in
their Settings Row Group layout.

### Canonical components

Use these components:

- `components/modals/AgentModal.vue`
- `components/modals/AgentModalMultiStep.vue`

`AgentModal` owns the dialog shell. It owns the title, Back, Close, Cancel, body
scroll, and footer layout. `AgentModalMultiStep` adds stable picker layout and a
subtle step transition. The feature component owns its data and step history.

Do not migrate `AgentMemoryPanel.vue` into this pattern. Memory needs separate
design work.

### Layout contract

| Area       | Rule                                                                                                                                                                                                                                                                                                                                                           |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Width      | Use `2xlarge` by default. Keep one width for all steps.                                                                                                                                                                                                                                                                                                        |
| Header     | Keep Back on the left and Close on the right. Do not add a divider under the header.                                                                                                                                                                                                                                                                           |
| Title      | Use an editable local name when the asset supports one. Show the asset icon beside the name in tool configuration modals.                                                                                                                                                                                                                                      |
| Body       | Let `AgentModal` own the outer body inset. Match the header: `--spacing--md` vertical and `--spacing--lg` horizontal. Do not repeat it on the first content wrapper. Focus the first body field. If there is no body control, use the dialog's default focus. Keep the title out of the initial focus order. Scroll the body only. Keep its scrollbar visible. |
| Footer     | Use the same inset as the header. Keep the footer's top divider. Put ghost Remove on the left. Put Cancel before the primary action on the right.                                                                                                                                                                                                              |
| Responsive | Support 375 by 667 pixels. Stack footer actions when necessary.                                                                                                                                                                                                                                                                                                |

Use CSS variables for all sizes, spacing, colors, and motion. Do not add a new
global dialog primitive.

Use `fit` for Skills. Use a 52rem content width. Keep it narrower than `full`.
Use `full` only when the user explicitly asks for the extra workspace.

Keep the header and footer fixed. Let the body scroll. Keep scrollbars visible
when the body or nested content can scroll. The Agent shell is the only scroll
owner for normal configuration forms. Do not put fixed heights or nested
scrollbars on MCP, node, or workflow configuration content. Let configuration
modals grow with their content. The shared Agent shell limits the dialog height
to the viewport with `--spacing--3xl` (64px) above and below.
On narrow screens, use `--spacing--md` for these gaps. The body scrolls only when
the dialog reaches this limit. Keep short modals sized to their content.
Picker steps can keep a minimum height for their result list.

Use one tab bar in tool forms that support either guardrails or approval. Open
Parameters by default and keep Advanced settings in that tab. Include tabs
provided by the tool, such as Settings. Put Guardrails last.
Use the localized guardrail type as the default pill label. Keep custom names.
Anchor the add guardrail menu to the button when it has a tooltip.
Put guardrails above approval in the Guardrails tab. Keep the approval toggle
and its destination selector together. Keep form edits when users switch tabs.
Return to Guardrails after a guardrail edit. Keep MCP configuration on one page.

Do not add top padding or a top margin to a modal's first content wrapper. The
shell supplies that space. Use the flush body only for a full-bleed workspace.
The workspace must then own all of its edge spacing.
Use `body-tone="subtle"` for read-only text, such as the knowledge file
viewer. It colors the body and removes the footer divider. Put notices about
the whole body in the `headerNotice` slot, so they stay in view. The tone
colors the notices too.
Keep the shell's bottom body padding when a footer is present. Leave
`--spacing--md` between the last form control and the footer divider, including
after scrolling to the end. Do not add this space again in individual forms.
Stretch footer action buttons on narrow screens. Keep checkbox controls at their
normal size.

When a nested credential or parameter editor dialog is open, release the parent
focus trap and block parent dismissal. The nested dialog owns Escape until it
closes. Render expanded parameter editors in the body portal above the Agent
modal.

### Title contract

Use the configured local name for schedules, skills, node tools, MCP servers,
workflow tools, and vector stores. Give new items a valid default name. Show the
pencil on hover. Keep the title clickable.

Show the asset icon beside the configured local name in tool configuration
modals. Use the same icon for direct edits and multi-step add flows.

Do not show a second Name field in the body. Show title validation next to the
title after the user selects Save.

Skills show `Add skill` on the upload screen. Show the editable skill name in
the title when the editor opens. Give a new manual skill a unique `New skill`
name. Show an imported skill's name after upload. Keep Name out of the
`SKILL.md` editor and show name errors beside the title after Save.

Keep the title read-only for external entities. Channels use the integration
label. Sub-agents use the selected Agent name. Custom tools stay read-only
because their reference schema has no local name.

### Action contract

Normal configuration has a Cancel button before the primary action. Cancel,
Close, Escape, and outside click discard changes. Back discards the current
step and returns to the preserved picker.

Put a non-destructive secondary action before Cancel. For schedules, use the
order `Preview`, `Cancel`, `Save`, and use the ghost variant for Preview.

Save stays enabled until a request starts. An invalid Save shows inline errors.
Successful Save, Add, and Remove actions close silently. Use a toast for a
server error. Keep a warning toast when the warning contains information that
the user must act on.

Existing removable items use a ghost bottom-left button with `trash-2`. Use
`Remove` for the label. New items and picker rows do not show Remove.

### Status contract

Use the same status treatment in Agent picker rows. Show a success check before
`Connected` or `Added`. Use `Added` for selected Sub-agents. Use muted `2xs`
text and `3xs` spacing. Keep warning and failure indicators distinct.

### Multi-step contract

Use the multi-step component for Channels, Sub-agents, Tools, MCP servers,
Workflows, Vector stores, and Skills.

For tools, keep selection and configuration separate. The picker owns search,
categories, rows, and connection entry points. After selection, route every
tool type through the same Agent configuration facade. The facade can delegate
to type-specific forms, but it must expose one title, credential, save, and
remove contract to the modal shell. Do not render a type-specific settings body
inside the picker.

Keep the picker mounted. Preserve its search query, selected category, and
scroll position. Always show the search input. Put a create row first when the
user can create the asset. Workflows use `Create workflow`. Sub-agents use
`Create agent`. Give the create row a short subtitle that describes the action.
While searching for tools, show matches from all categories and group them
under category headings. Hide the category tabs until the search is cleared.
Keep the outer modal body fixed on picker steps. Show a list scrollbar only
when the list content overflows. Do not show a scrollbar for an empty state.

A workflow dropdown, such as the guardrail Check workflow field, offers
`Create workflow` as a footer action when the user can create workflows. It
creates the same sample workflow as the tool picker, selects it, and opens it in
a new tab.

In the Channels picker, show a short description under each channel name. It
says what the channel does and what setup needs. Use small, muted text.

Put an explicit action in every selectable row. The action must name the
outcome. Use `Add node`, `Add MCP`, `Add workflow`, or the matching asset label.
When the list has no items or no search matches, show a centered, asset-specific
message. Do not use a drop zone or a decorative empty-state icon for a picker.
Use less space above the embedded search input and more space between the input
and the tabs.

Show Back for an add flow after the user leaves the picker. Do not show Back for
a direct pill edit. Save, Cancel, and Close exit the complete flow.

### Exceptions

| Case                   | Exception                                                                                                                                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Skills                 | Use `fit` with a 52rem content width. Keep it narrower than `full`. Use the flush Agent body so the file workspace does not get double padding. Keep the file navigation and editor inside the scrolling body. |
| Dangerous confirmation | Keep its explicit Cancel and primary actions. Examples are Agent, file, and session deletion; unpublish; revert; eval regeneration; LangSmith export; and managed Slack app removal.                           |
| Channel removal        | Use `AgentChannelRemoveConfirmation`. It stacks over the channel modal and matches the Agent confirmation. Slack adds its app deletion choice in the slot.                                                     |
| Knowledge file viewer  | A file is deleted, not removed: its one collection or agent loses it. Use a ghost `Delete file` with `trash-2` in the danger text color, and no Cancel. It opens the file deletion confirmation.               |
| Small utility dialog   | Keep an appropriate small size. Use Cancel and one bottom-right primary action. JSON import and Agent duplication use this rule.                                                                               |
| Channel platform setup | A platform-owned setup action can stay in the inline modal content. The Agent shell still owns navigation and dismissal.                                                                                       |
| Memory                 | Do not migrate Memory into this pattern in this change.                                                                                                                                                        |

When the skills module is on, `Add skill` opens the `Skills` picker. Show only
project and global skills that the agent can use. Disable a skill if its name
is too similar to the name of an attached skill. Explain why in a tooltip.

Select a row to open a read-only preview. Show the description as text and
render the instructions and references as Markdown. Show `Back` to return to
the picker and `Close` to close the modal.

- For a skill that is not attached, show `Add to this agent` or
  `Add to this server`. For an attached skill, show a switch in the header.
  A change to the switch takes effect immediately. Keep the modal open and
  keep any unsaved edits.
- If the user can edit the skill, show `Edit shared skill`. Warn the user if
  the change can affect other agent drafts. `Save skill` returns to the
  updated preview. It does not attach or detach the skill. If the save fails,
  keep the editor open with the user's changes.
- Show `Dependencies` in the header menu when agents use the skill or its
  files link to workflows. When the user detaches the skill from the agent,
  hide `Move` and the actions that change the agent's skill version.

`Create skill` opens the upload screen. `Back` returns to the picker.
For a new skill, use the header menu to select the project or `Global`.
Show `Global` only if the user can create global skills. Inline agents keep
their skills in the node. They do not need the picker or a location choice.

Render Mermaid code blocks as diagrams in the skill view. Keep the source in a
collapsed section below each diagram. If a block cannot render, show its source
as code. Keep the original Markdown in the editor.

Check an open shared skill for saved content changes every 30 seconds while the
tab is visible, on return to the tab, and after a failed save. Show a persistent
notice when the content changed elsewhere. Keep the user's draft and block Save
until the user refreshes. Let the user compare the latest saved content with the
draft. Refresh loads the latest content and updates the save baseline. Ask for
confirmation before it discards unsaved content. Keep separate availability
selections. A failed refresh keeps the draft. Pinned agent skills keep their
existing version controls. Refresh also updates the saved scope. Keep an explicit
local scope selection, but do not turn an old scope into a new local change.
Hide Restore while a refresh is required. Let keyboard users focus the disabled
Save button to read its explanation. On small screens, put notice actions below
the message.

An attached skill that the draft pins to an older version opens read-only, with
the hint that the agent uses an older version. Its primary action is
`Use latest version`. The action removes the pin, saves the draft, and opens
the latest version in the editor.

New skills start with an upload screen. Make `Upload folder` the primary
action. Support a single `SKILL.md` file and folder drops. Put `Add manually`
below the drop zone, inline with the prompt. Keep the same font and underline.
Change only its text color on hover. Do not show a background. Hide the footer
until the editor opens. Show Back for manual creation. Back discards the draft
and returns to the upload screen.
Existing skills open in the editor. Keep the body field order: When to use this
skill, What the skill does, and Allowed tools. Use `Save skill` to confirm.

Show the selected location in the skill header. A new skill picks its location
in the `Change location` menu of the header. The menu lists only the other
locations. After a new selection, keep the previous location available so the
user can undo the selection before they save.

A saved skill does not use that menu. It shows `Move`, which opens the move
dialog, the same dialog that moves a workflow. The move applies at once and
sends only the new location, so empty or invalid fields do not block it. The
editor stays open, and the user's unsaved edits stay unsaved.

### Review checklist

- Confirm the modal uses `AgentModal` or `AgentModalMultiStep`.
- Confirm tool configuration titles show the asset icon.
- Confirm an editable title replaces a duplicate Name field, including Skills.
- Confirm Back appears only when a previous step exists.
- Confirm Close is top-right and disabled during a request.
- Confirm Cancel appears before the primary action.
- Confirm Remove is explicit, uses ghost styling, has `trash-2`, and appears only for existing items.
- Confirm Save is bottom-right and reveals inline errors.
- Confirm picker state survives Back.
- Confirm search stays visible and empty copy names the asset.
- Confirm a permitted create action appears before the list.
- Confirm success closes silently.
- Confirm UI text uses i18n.
- Confirm the layout works at 375 by 667 pixels in light and dark themes.

## Recoverable plan errors

Show rejected plan input and revision conflicts in the normal tool-call row.
Keep the warning icon and use a short tooltip. Do not show a separate error
callout or a Fix with Assistant action for these errors. Keep the full input
and output in the collapsed details and the trace. Keep earlier failed calls
visible after a successful retry. Unexpected failures keep the existing error
treatment.

## Plan progress

Read the current plan from the server. Historical tool results do not define the card.
Refresh on conversation load, job updates, plan-tool completion, and reconnection.
Accept status changes with an unchanged plan revision. Discard superseded requests.

Use calculated task statuses for progress, the spinner, timing, and visibility.
Count each standalone task and empty group as one task. An empty group stays Pending.
When a group has subtasks, count those subtasks instead of the group.
Show `paused` as **Stopped**. A capacity reservation does not start the spinner.
Hide the card when all leaves have final statuses or the plan is closed.
Parent-run tasks need explicit updates. Delegated tasks follow their owning job.

## Stop tasks in Agent Preview

Place **Stop all tasks** beside **View trace** in the expanded plan card.
Use the same action in the background task card when there is no plan.
Hide the stack during the request and show the inline stop status.
Keep the user's expansion choice. Restore focus when the action disappears.
Keep the action available while the plan has unfinished work. This includes
planning and result review between tasks. Hide it after the plan stops or ends.

Hide the stack immediately when the user selects **Stop all tasks**. Show an
inline **Stopping all tasks…** status and **This may take a while** at the end
of the scrollable transcript. Keep stop, summary, and retry statuses in the
chat flow. Do not attach them to the composer. After the captured work settles,
show **Preparing a summary…** until the reply appears.
Keep the stopped stack hidden. Explain the outcome in a brief chat reply.
Keep this reply and its **View trace** link in message history. Later messages,
continuation, and reloads must not remove it. Each Stop keeps its own reply.
Use plain reply text, as the paused wireframe shows. Do not add a collapsed card.
If the summary has no text, keep a factual fallback in that same history entry.
Keep results and **View trace** available. Do not claim that external actions
were undone or that late work cannot run.

Hide the stack when work finishes. Show **Preparing the summary…** in the
scrollable transcript while the final reply has no text. Replace that status
with the model's reply as text arrives. Keep **View trace** below the status
and the reply. Keep the reply and link after later messages and reloads. Use
plain chat text with a link row below it. Do not show a second loading indicator
or a collapsed result card for the final batch. Keep partial result cards while
other tasks continue. Keep a factual fallback and trace access if no summary
text arrives. Do not add artifact links until that feature is available.
A result batch is not final while the plan has unfinished tasks. Keep the
partial result card if the reply starts another background job or adds more
plan work. Do not attach the final-summary trace link to that progress reply.
Keep the stack visible after a recovered tool error if work is
still active. A failure to stop shows an inline explanation and **Retry stopping**.
Keep the stack hidden during that failure. A report failure shows a factual
fallback with trace access.

Stop remains resumable in the same chat. The user names tasks in a message for
selective continuation. Show the stack again after continuation succeeds or
new work starts. A new message alone does not resume stopped tasks. Keep the
paused task states and completed results. Do not add row controls.

The acknowledgement uses the normal message queue. Disable tools and steering
for this reply. Composer Stop controls only the current response, including
the acknowledgement. Discard older queued input when Stop starts. Process later
messages after the acknowledgement. Restart completion is best effort.

## Safe testing empty state

Use `AgentTestRunEmptyState` in the Preview dock and the standalone Preview
page when safe testing is on. Keep the free space above and put the content by
the composer. Do not show a centred hero: users read centred text as a
description of the Agent.

Show a small `Test your agent safely` box first. Its text depends on the
simulation backend that the test-run tools route reports: the Gym uses a test
copy of the apps, the LLM mock makes up the replies, and with no simulator the
app calls are blocked. When the server does not report a backend, do not name
one. Below the box, show `Try a scenario or write your own` and up to
four scenario cards. Generate the scenarios when the empty state opens. Cache
them for each saved Agent version. A click on a card sends its prompt through
the host send, so the composer draft stays. Focus moves to the composer. Show
a channel scenario's source, for example `#support`, as a small tag above the
prompt. Show the generic starter chips only when the Agent cannot generate
scenarios or generation fails.

## Extend this document

Add a section when an Agent-specific pattern applies to two or more Agent
surfaces. Keep implementation details with the owning pattern. Do not duplicate
global Design System guidance.

## Model-defined inputs

Use `ParameterInputFull` for workflow inputs and node tool parameters.
It owns the field label, Fixed/Expression controls, AI button, model chip,
and hover and focus behavior. Use its controlled input mode for workflow
bindings. Keep binding conversion and optional input guidance in the caller.
Hide the Edit value action in read-only forms. Keep input issues visible
beside the model label.

## Tool approvals

Use `N8nApprovalCard` for Preview tool approvals, including background child
approvals. It owns the shared layout, keyboard controls, and standard choices
for the Assistant and Agent Preview. Pass the app catalog labels through
`useApprovalCardLabels`.
Use the description slot to show the Agent name and the requested tool name.
Show a node icon only when configured tool metadata identifies its node type.
Use the localized Agent label when no name is available.
Show the Agent's short approval description above the available tool arguments
in the shared card. Show the arguments supplied for display by the backend.
Respect redacted requests. Use the same description in connected channel
approvals. Offer only approve-once and deny there. Leave space for the
card's outline and shadow inside scrollable containers.
Keep approval policy and response payloads in the caller. Show the session
option only when the backend supports it. Replace the Preview composer with
pending tool approvals, including background child approvals. Restore the
composer and its draft after the approvals are resolved. Show one approval
at a time, as the Assistant does. Advance to the next pending approval after
each response. Use the existing child task order for background approvals.
Focus each approval as it appears. Return focus to the composer after the last
decision. Replace the composer with an open question card in the same way.
This applies to built-in cards and host extension cards. Keep tool steps,
waiting cards, and display cards in the conversation.
If a surface keeps a resolved card, show the decision without active actions.

Use one card on the Build tab for Guardrails, Approval, and Monthly usage.
Use full-width dividers between sections and budget rows. Each section expands independently.
Open Guardrails by default. Open Approval when the Agent has an approval.
Open Monthly usage when a monthly budget or session cap is set. Let users
collapse configured sections. Open other configuration disclosures when they
contain saved settings, such as workflow inputs, vector stores, or individual
MCP tool permissions.
Show Approval when the module is enabled. Use pills to show the configured
destinations. Each pill opens its settings.

Use a shared destination menu. For a tool, list existing approvals first. Add a
divider before the options to create an approval. List Workflow before the
connected channels.
Open the destination pane on pointer hover or keyboard activation. Include search
in that pane and fetch more results as the user scrolls. Group people and channels.
Anchor the source menu to its trigger. Position the destination pane separately
so that loading or resizing results does not move the source menu. Render the
Build tab menu outside the editor column so it stays anchored beside either
chat panel. Keep menus inside their settings dialogs.
Create the approval when the user selects a destination. Use workflow or recipient
names by default and show the platform as an icon. Preserve explicit name overrides.

Show Send to below Require approval while the toggle is on. Use a full-width
divider between these rows. In workflow tool settings, put Advanced in its own
section after the other settings. In MCP settings,
include Send approval to after the tool permissions in the same bordered group.
Open these sections when an approver is attached. Start them collapsed when
empty. When expanded, show the ordered approvers and an Add approver action. Allow attaching an existing approval from the same menu.
Every selected approver must approve, in the order shown.

In a conversation, ask the requester before contacting configured reviewers.
Explain in that request that their confirmation starts external review. Rejecting
stops the sequence without contacting reviewers. Do not offer session approval
for this first step when external review is configured. Workflow and scheduled
runs skip this step because there is no chat requester. During external review,
show a fixed waiting message with no approval actions in the requester's conversation. Name the tool that is
waiting and include its approval description. The configured workflow or channel
owns approver access.

Use the same destination menu in the approval settings modal. Display the current
destination in its trigger. Put tool attachments and expiry in a separate section.
Update the automatic name when the destination changes. Expiry defaults to Never
expires. Offer one hour, one day, and one week. Apply modal edits on Save.

Attach the plan card directly above the approval card. Keep both in one stack
without a gap. Use the standard approval header with the Agent and tool names.
For background tasks, show **Approval for [task title]** above these names inside
the approval header.
Keep the approval card in front of the plan card's overlapping lower edge.

In the session timeline, show pending background tool approvals below their
job row. Use the shared approval card and disable automatic focus so rows do
not take focus as the user scrolls. Keep each card disabled while its response
is pending. Remove its choices when the approval is resolved.

## Preview composer queue

Use one action on the right. Show Stop when a turn can be stopped and the
composer has no text or attachments. Otherwise, show Send. Keep file and voice
input available during a turn.
Stack the background task card above the composer. Attach pending messages to
the top of the composer. Use `--background--subtle` for the queue background.
Use `--color--neutral-600` for queue text and the Send now label in light mode.
Use `--text-color--subtler` in dark mode. Use `--color--neutral-400` for all queue
icons. Use `--border-color--subtle` for the dividers.
Use `xs` text and `medium` icons. Keep the action targets at least 24 by 24 pixels.
Show a single queued message without a toggle or drag handle.
Collapse the full list when the queue has two or more messages. Show the total
message count in the header. Keep messages in queue order when expanded.
Keep pending messages out of the conversation until processing starts. Give each
message a Remove action. Hide an empty queue section. Removal discards the
message. It does not restore the composer draft.

Edit removes the pending message from the queue and restores its text and attachments in the composer. Restore the draft only after removal succeeds. Disable Edit while the composer has a draft. Alt/Option+ArrowUp in the composer edits the last queued message. Ignore the shortcut if that message is busy or the composer has a draft. Send uses the normal message path and adds the message to the end of the queue if a turn is still running. Do not pause the queue.

Show drag handles only when the queue has two or more messages. Put a six-dot drag handle on the left of each pending message in that queue. Drag the handle to move the message. Support the Up and Down arrow keys on the handle. Expand the queue when a drag starts or a message moves. Keep keyboard focus on the moved message. Show the new order during saving. Disable queue actions while the order saves. Messages reserved for steering cannot move. If the move no longer applies, refresh the queue and show an error.

Put the action to send a message to the current execution immediately before Edit. Use the existing corner-down-right icon with the Send now label on its right. Use the existing button and tooltip. Enable it only when the server reports an eligible execution. Keep an accepted steering request in the panel with a waiting status. Disable its actions until the runtime consumes it or returns it to ordinary queue processing. When the runtime consumes the message, show it between the surrounding assistant output. Keep Stop bound to the same execution.

## Preview retries

Show Resend message inside the latest error callout only for errors that explicitly
support retry. Use the outline button style, as Fix with Assistant does. Support the
saved empty-answer error and the stream-stall error. Do not offer resend for other
failures. Send the original message and its attachments through the normal send
action. Keep the failed turn visible. Move the button below the text when needed.
Disable resend while a draft, queued message, active turn, or blocked send exists.
Keep the message unchanged if an attachment cannot load.

## Versions and publication

Use separate Versions and Publish Timeline tabs. Versions show saved drafts,
including versions that have never been published. Show the current draft and
the published version with separate status markers. The timeline keeps each
publication and unpublication event, including repeated publication of a version.
Show unknown durations for incomplete legacy records.

Use the small Agent modal shell for version details and publication. Reuse the
workflow version name and description fields. Require a nonblank version name
in both dialogs. Prefill an unnamed version with `Version <first 8 ID characters>`.
Select the name text on initial focus. Keep the description optional. Keep Cancel
before Save or Publish. Keep entered values when the request fails.

Order version actions as Restore version, Publish version, and Name version.
For the published version, replace Publish version with Unpublish agent.
Keep automatic draft saves unnamed unless the user names them.

Flush pending editor changes before opening the publish dialog. Keep the selected
saved version fixed while the dialog is open. Later edits remain in the draft.
Editing version details does not create another saved version. Restoring a version
creates a new draft without copying the version name or description.

## Workflow links beside selectors

Whenever a control selects or references a workflow, place a ghost `N8nIconButton`
with the `external-link` icon (`size="small"`) directly beside the selector to
open that workflow in a new tab. Hide the button when no workflow is selected.
Use `agents.toolConfig.workflow.target.open` for its `title` and `aria-label`.
