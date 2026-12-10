# Agent design language

This document defines reusable Agent interface patterns in this module. Add
patterns as the interface develops.

## Scope

- Keep Agent-specific components and behavior in this module.
- Use Design System components and CSS variables.
- Do not add or change a global Design System primitive for an Agent-only need.
- Put all user-facing text in i18n.
- Test responsive layouts at 375 by 667 pixels and in light and dark themes.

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

In the existing form layouts, show Build, Knowledge, Sessions, and Settings
from the first visit to a new Agent. Let users switch tabs before they save or configure the Agent. Keep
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

## Agent visualization

The standalone prototype opens Build on the canvas. Keep the Assistant open on
its left. Give chat half the workspace. Use the workflow segmented control for
Build and Sessions. Center it over the canvas or session workspace, with half
its height above the header border and half below. Keep it outside the header
scroll container. Move its center with the chat resize boundary. Keep explicit
host layouts unchanged. Override experiment display choices in this branch
without recording an experiment exposure. Embedded artifacts keep their existing
editor.

Open Settings from the header icon in the Agent modal shell. Open the existing
configuration components from canvas actions. Keep the form editor out of the
main prototype view. Keep edits in the current autosave and permission flows.
Emit instruction and numeric setting edits immediately from modal content. The
view owns save debouncing, so closing a dialog must not discard the last edit.
Keep name and appearance editing in Settings.

Show only configured categories. Keep deactivated configured items visible.
Keep one incoming Start agent node on the left. Use the workflow manual-start
icon, trigger corner shape, and output handle. Use dotted arrows with a dot
that travels toward the parent. Apply this direction to every entry descendant.
Show the start question when no channel or schedule is configured. Do not call invocation a trigger.
Do not infer inbound workflow references from outgoing workflow tools.

Combine files, vector stores, and skills under Knowledge. Keep memory separate.
Keep MCP beside tools. Keep the Agent icon and gradient at the center. Keep its
name in the accessible label. Use large icons and labels below the category
nodes, as on the workflow canvas. Wrap labels and keep the specific service
icons from configuration pills. Show saved tool descriptions, schedule names,
formatted schedules with timezones, and configured channel behavior when the
data exists. Keep unknown metadata factual.

Put a plus node in the last right-hand slot for categories that are not
configured. Use the same curved connection and layout as the other nodes. Show
a group's plus tendril among its children when that group opens. Knowledge
offers files, skills, and vector stores. Use the existing creation flows. Hide
add and edit actions under edit locks and read-only access.

Expand a group into separate child nodes on the graph. Highlight each open
parent with the workflow selected ring. Do not show a back button on the Agent
icon. Click the parent again to collapse its whole branch. Keep other open
branches independent. Animate new children out from their parent. Keep closing
children and their links visible while they shrink back into the parent. Remove
them after the return animation. Keep the viewport bounds until the children
return. Grow capability branches to the right and entry branches to the left.
Keep the same entry node shape and incoming flow on each entry descendant.

Use the rendered node bodies and label bounds to pack the graph. Use fixed node
and two-line label bounds only until measurements are available. Keep categories
around the hub on their resting arc. Move an opened parent outward to make a
pocket for its children. Tuck the other spokes slightly toward the hub. Keep
their heights and the entry point stable for a single open branch. Fan children
along a shallow arc. Pack only open branches that overlap; do not move every
parent into a column. Pack only node rectangles that share horizontal space. Do
not reserve a whole subtree height beside every parent. Center each parent on
its children. Use outward-facing connection ports so child links stay outside
the parent column. Use parent paths as keys so two skills can each show their
own reference file.

Support background dragging and Shift+scroll panning. Zoom around the pointer
with scrolling or trackpad pinch. Provide workflow-style zoom, 100%, and fit
controls. Support +, -, 0, 1, and arrow keys. Keep automatic framing at a
readable scale. After manual navigation, preserve the viewport through
expansion, collapse, measurement updates, and animation. Fit to view explicitly
resets the framing. Convert node drag distances through the current zoom. Keep
closing nodes and links in the graph bounds until their return animation
finishes.

Match workflow labels with the medium font size, medium weight, small line
height, two-line clamp, and label spacing. Do not show node content on hover.
Click a group to toggle its children. Click a leaf to open its existing
configuration modal. Open Instructions directly in the shared Markdown editor
within the Agent modal shell. Do not wrap it in a builder column or form card.
Keep one scroll area inside the editor. Keep modal dismissal in the modal.
Escape on the graph closes the most recent open branch. Keep model selection
available outside the graph at the bottom left. It opens the existing model and
credential picker.

Use the canvas background and workflow arrow markers. Colour links with the
Agent gradient, including its angle and stops. Use gentle Bézier curves that
drift with their nodes. Keep a subtle halo behind each link. Do not add tidy-up
controls or configuration side panels.

Give each node a small, slow drift around a fixed position. Do not rotate nodes
around the Agent. Focus, expansion, and drag hold only that node still. Keep the
others moving. Stop motion only with the explicit control or reduced motion.
Return a dragged node to its resting position on release. Do not open it after a
drag. Show all children in an open branch. Keep every node reachable by panning
and zooming on small screens.

Put the model picker at the top right of the canvas. Do not show a Stop motion
button. Keep reduced-motion support. In this prototype branch, use the shared
Build/Test composer switch as the only chat mode control. Hide the separate Test
agent button. Default the chat and canvas to an equal width split, regardless of
experiment enrollment. Let users resize the shared chat boundary. Save one ratio
for Build, Test, and Sessions. Preserve that ratio when users switch tabs or
reopen chat. Allow either chat to close. Give the canvas the full width while
chat is closed. Reopen the selected mode without replacing either conversation.
Test reuses the existing chat and its validation and permission checks. Keep
both chats mounted. In the prototype, Test uses the left chat area. Selecting
Build reveals the Assistant. On narrow screens, put chat above the canvas. Keep
a closed Test dock hidden so its offscreen transition cannot cover the canvas.

Map build validation issues to their configured items and parent categories. Use
the workflow warning triangle and orange outline. Show translated reasons in the
existing configuration modals and accessible node descriptions. Show core
configuration issues beside the Agent and model control. Never show raw
validation codes.

Use live Test events for activity. Highlight configured tools and their parent
sections while handlers run. Match workflow runtime names and MCP server
prefixes. Match skill and file reads from their inputs. Keep concurrent calls
independent. Keep a short completion highlight so fast calls remain visible.
Retain failed call warnings until retry, a new run, or a session change. Do not
mark canceled calls as failures. Clear in-flight activity when the stream stops.

Use the workflow green rotating border for active items. Use the circular
building indicator around the Agent while Test or the Assistant works. Keep
its colour effect outside the circle. Mask the interior after blur. Respect
reduced motion and Stop motion. Do not infer internal loading that emits no
event. Keep runtime session-path and aggregate branching views out of scope.

## Setup checklist

In the setup header experiment, show `Finish setup` beside `Test Agent` in the
Agent identity header. Otherwise, keep it in the top navigation bar.
Show it after the Agent exists and the Assistant finishes building it.
Hide it when the Agent is published, including when the draft has pending changes.
Keep the checklist hidden while the Assistant builds or updates the Agent.
Use this behavior in Agent artifacts. The standalone builder shows visualization
instead.

## Item context menus

Use `AgentItemContextMenu` for removable configuration chips. It wraps the
Design System context menu and shows one destructive `Remove` action.
Keep normal-click editing and existing modal removal controls.

In the standalone Agent Builder, put `Activate` or `Deactivate` before `Remove`
for tools, workflow references, skills, sub-agents, and schedules. Use `play` for
`Activate`, `timer` for `Deactivate`, and `trash-2` for `Remove`.
Put `Remove` in a separate group below a divider.
Keep these actions out of inline Agent editors and channel,
MCP, vector store, and memory menus. Schedules use this menu instead of a modal
switch. Activation edits the draft and takes effect in production after publish.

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
only to project scoped skills.` Typing `@` does not open the workflow list. When a saved
project skill mentions workflows, the scope menu disables the other scopes,
with a note that tells the user to remove the workflows first. The saved scope
stays enabled.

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

When the skills module is on, `Add skill` starts with the `Skills` picker. The
picker shows only skills that the Agent can use: skills of its project and
global skills. Group them in the tabs All, the project name, and Global. Do not
show a scope label or an icon in a row. Each row has a switch with the label
`Attached` or `Detached`. The switch saves at once and keeps the picker open.
This is an exception to the explicit row action. Disable a skill whose name is
hard to tell apart from an attached skill, and give the reason in its tooltip.
A row click opens a read-only preview with Back, Cancel, and `Add skill`. The
preview of an attached skill shows `Detach` instead of `Add skill`. Both
actions return to the picker. Do not edit a skill from the picker.
`Create skill` shows on every tab. It opens the upload screen, and Back returns
to the picker. The first field of the skill form is `Where can this skill be
added?`: `This project` or `Global`. Each choice has an icon. The field starts
from the tab: the Global tab starts at `Global`, and the other tabs at
`This project`. Only a user who can create global skills sees `Global`; for
other users the Global tab also starts at `This project`. An existing skill that the
user can edit shows the same field. Disable it, with a tooltip that gives the
reason, when another Agent uses the skill. `Save skill` stays disabled until
the user changes the skill or its target. Do not show the field for an inline
Agent, which keeps its skills in the node. Then `Add skill` creates the skill on
the Agent, without the picker.

Show a read-only skill as a document, not as a disabled form. Show each label
in muted text without the required mark, the description as text, and the
instructions and references as rendered markdown. Put a muted hint before Cancel that tells the
user how to edit the skill, or whom to ask. A skill that the user can use but
not edit opens this way. Hide Save. Keep `Detach` for an attached skill, and
`Add skill` for a preview of a skill that is not attached.

Render Mermaid code blocks as diagrams in the skill view. Keep the source in a
collapsed section below each diagram. If a block cannot render, show its source
as code. Keep the original Markdown in the editor.

A skill that the draft pins to an older version also opens read-only, with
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

Show the selected scope in the skill header. The Change scope menu lists only
other scopes. After a new selection, keep the previous scope available so the
user can undo the selection before they save.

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
