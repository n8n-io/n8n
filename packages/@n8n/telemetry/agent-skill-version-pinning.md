# Agent Skill version pinning telemetry

This document defines the telemetry events, properties, adoption denominator, and reproducible queries for Skill version pinning in persisted Agents (CONTEXT-645).

## Events

### `Agent skill version changed`

Fires on the backend after a database transaction commits a change to how an attached Skill selects its version in an Agent draft (`agent_skill_dependency`).

- Emits once for each affected Skill.
- Failed requests, rolled-back transactions, and unchanged requests emit nothing.
- Attaching a Skill that follows latest emits nothing.
- Removing a Skill from an Agent emits nothing.
- Automatic pins stored for saved Agent versions (`agent_version_skill_dependency`) emit nothing.
- Every payload carries `user_id`, so both RudderStack (BigQuery) and PostHog receive the event. The event is not on `POSTHOG_EVENTS_BLACKLIST`.
- Payloads contain IDs, enums, booleans, and version numbers only. They never contain Skill names, descriptions, instructions, or file contents.

| Property | Type | Meaning |
| --- | --- | --- |
| `agent_id` | string | Target Agent ID. |
| `project_id` | string | Project ID of the Agent. |
| `user_id` | string | Acting user ID. Required for PostHog delivery. |
| `skill_id` | string | Attached Skill ID. |
| `action` | `pin` \| `change_pin` \| `use_latest` | Transition applied to the draft Skill reference. |
| `origin` | `explicit` \| `agent_restore` \| `skill_edit_unpin` | Why the draft pin changed. Filter `origin = 'explicit'` for deliberate version selection. |
| `surface` | `user` \| `builder` \| `mcp` | Actor surface: editor/API user, Instance AI builder, or MCP client. |
| `previous_selection` | `latest` \| `pinned` \| `unattached` | Selection state before the write. `unattached` means a new ref was attached directly with a pin. |
| `selection` | `latest` \| `pinned` | Selection state after the write. |
| `previous_version` | number (optional) | Skill version number the draft ran before the write. Absent when `previous_selection = 'unattached'`. |
| `selected_version` | number | Skill version number the draft runs after the write. |
| `latest_version` | number | Latest saved version number of the Skill when the write committed. |
| `is_older_than_latest` | boolean | `true` when `selection = 'pinned'` and `selected_version < latest_version`. Always `false` for `use_latest`. |

### Aggregate draft pin state on Agent lifecycle events

The following existing backend events carry three additive optional properties that report the Agent draft's Skill pin state at event time:

- `User created agent`, `Builder created agent`, `MCP created agent`
- `User modified agent`, `Builder modified agent`, `MCP modified agent`
- `User published agent`, `Builder published agent`, `MCP published agent`

| Property | Type | Meaning |
| --- | --- | --- |
| `draft_skill_count` | number (optional) | Total Skills attached to the Agent draft, including `0`. Absent on rows before CONTEXT-645 and when a pinned-Skill version lookup (or draft Skill ref read on publish) fails. |
| `draft_pinned_skill_count` | number (optional) | Attached draft Skills with a draft version pin (`agent_skill_dependency.skillVersionId`), including `0`. Never counts automatic pins in saved Agent versions. Absent on rows before CONTEXT-645 and on lookup failure. |
| `draft_outdated_pinned_skill_count` | number (optional) | Attached draft Skills pinned to a version older than the Skill's latest saved version at event time, including `0`. Absent on rows before CONTEXT-645 and on lookup failure. |

On publish events, `skill_count` describes the published Agent version, while `draft_skill_count`, `draft_pinned_skill_count`, and `draft_outdated_pinned_skill_count` always describe the Agent draft.

## Adoption denominator

Restrict adoption ratios to observed active users or persisted Agents that have attached Skills and access to Skill version selection:

- **Eligible Agents**: Persisted project Agents with `draft_skill_count > 0` on at least one lifecycle event in the window. Inline workflow-node Agents (`localSkills`) do not support version selection and do not emit these persisted Agent lifecycle events.
- **Eligible users**: Distinct observed users (excluding internal and test accounts) who created, modified, or published a persisted Agent with `draft_skill_count > 0` in the window.
- **Permission note**: Skill version selection has no separate feature flag. Any user with `agent:update` on a persisted Agent can pin or unpin an attached Skill version.

## Rollout boundary, reporting interval, and coverage limits

- **Rollout boundary**: Filter to timestamps on or after the release deployment date where CONTEXT-645 shipped, and require `draft_skill_count IS NOT NULL` on lifecycle events. Historical rows before CONTEXT-645 omit these fields; do not coalesce `NULL` to `0`.
- **Reporting interval**: Event-driven. The backend attempts to emit counts on every committed Agent draft creation, draft modification (including config saves, Skill changes, pin changes, and Agent restores), and Agent publish. If a pinned-Skill version lookup (or the draft Skill ref read on publish) fails, the lifecycle event still fires without the three optional count fields.
- **Snapshot aggregation rule**: Aggregate draft state fields are point-in-time totals for one Agent draft, not increments. Take the latest event per `agent_id` in the window and break timestamp ties by event `uuid`; do not sum counts across multiple events for the same Agent.
- **Coverage limits**:
  - Covers observed active Agents only. Dormant drafts that are never created, modified, or published during the window emit no row.
  - A failed pinned-Skill version lookup (or a failed draft Skill ref read on publish) omits all three optional `draft_*` count fields from that lifecycle event. In latest-state snapshot queries, select the latest lifecycle event per Agent first and then exclude Agents whose latest event is missing any count, so stale earlier snapshots do not stand in for a newer incomplete event.
  - If a Skill receives a new version after an Agent draft was last modified or published, an existing pin to the prior version becomes older than latest without emitting a new Agent event until that Agent is next modified or published.
  - Excludes self-hosted instances with diagnostics disabled and PostHog internal/test accounts (`filterTestAccounts: true`).
  - Does not estimate historical pinning usage before rollout.

## Reproducible PostHog HogQL queries

Set the UTC date range to start on or after the CONTEXT-645 rollout date and enable `filterTestAccounts: true` (matching the configured internal-user exclusion).

### 1. Explicit pin, re-pin, and return-to-latest actions

```sql
SELECT
  properties.action AS action,
  properties.surface AS surface,
  properties.is_older_than_latest AS is_older_than_latest,
  count() AS event_count,
  count(DISTINCT distinct_id) AS distinct_users,
  count(DISTINCT properties.agent_id) AS distinct_agents
FROM events
WHERE event = 'Agent skill version changed'
  AND properties.origin = 'explicit'
  AND timestamp >= toDateTime('{start_utc}')
  AND timestamp < toDateTime('{end_utc}')
GROUP BY action, surface, is_older_than_latest
ORDER BY action, surface, is_older_than_latest
```

### 2. Origin breakdown (explicit vs restored vs automatic skill-edit unpin)

```sql
SELECT
  properties.origin AS origin,
  properties.action AS action,
  count() AS event_count,
  count(DISTINCT distinct_id) AS distinct_users,
  count(DISTINCT properties.agent_id) AS distinct_agents
FROM events
WHERE event = 'Agent skill version changed'
  AND timestamp >= toDateTime('{start_utc}')
  AND timestamp < toDateTime('{end_utc}')
GROUP BY origin, action
ORDER BY origin, action
```

### 3. Adoption rate against eligible users and Agents

```sql
WITH eligible AS (
  SELECT
    distinct_id,
    properties.agent_id AS agent_id
  FROM events
  WHERE event IN (
    'User created agent',
    'Builder created agent',
    'MCP created agent',
    'User modified agent',
    'Builder modified agent',
    'MCP modified agent',
    'User published agent',
    'Builder published agent',
    'MCP published agent'
  )
    AND toInt64OrNull(toString(properties.draft_skill_count)) > 0
    AND timestamp >= toDateTime('{start_utc}')
    AND timestamp < toDateTime('{end_utc}')
),
explicit_pinners AS (
  SELECT
    distinct_id,
    properties.agent_id AS agent_id
  FROM events
  WHERE event = 'Agent skill version changed'
    AND properties.origin = 'explicit'
    AND properties.action IN ('pin', 'change_pin')
    AND timestamp >= toDateTime('{start_utc}')
    AND timestamp < toDateTime('{end_utc}')
)
SELECT
  (SELECT count(DISTINCT distinct_id) FROM eligible) AS eligible_users,
  (SELECT count(DISTINCT distinct_id) FROM explicit_pinners) AS explicit_pinning_users,
  (SELECT count(DISTINCT agent_id) FROM eligible) AS eligible_agents,
  (SELECT count(DISTINCT agent_id) FROM explicit_pinners) AS explicit_pinning_agents
```

### 4. Aggregate draft state (latest observed state per Agent)

```sql
WITH latest_events AS (
  SELECT
    properties.agent_id AS agent_id,
    argMax(
      tuple(
        toInt64OrNull(toString(properties.draft_skill_count)),
        toInt64OrNull(toString(properties.draft_pinned_skill_count)),
        toInt64OrNull(toString(properties.draft_outdated_pinned_skill_count))
      ),
      tuple(timestamp, toString(uuid))
    ) AS latest_counts
  FROM events
  WHERE event IN (
    'User created agent',
    'Builder created agent',
    'MCP created agent',
    'User modified agent',
    'Builder modified agent',
    'MCP modified agent',
    'User published agent',
    'Builder published agent',
    'MCP published agent'
  )
    AND timestamp >= toDateTime('{start_utc}')
    AND timestamp < toDateTime('{end_utc}')
  GROUP BY agent_id
),
latest_draft_state AS (
  SELECT
    agent_id,
    tupleElement(latest_counts, 1) AS draft_skill_count,
    tupleElement(latest_counts, 2) AS draft_pinned_skill_count,
    tupleElement(latest_counts, 3) AS draft_outdated_pinned_skill_count
  FROM latest_events
  WHERE tupleElement(latest_counts, 1) IS NOT NULL
    AND tupleElement(latest_counts, 2) IS NOT NULL
    AND tupleElement(latest_counts, 3) IS NOT NULL
)
SELECT
  count() AS observed_agents,
  countIf(draft_skill_count > 0) AS agents_with_skills,
  countIf(draft_pinned_skill_count > 0) AS agents_with_pinned_skills,
  countIf(draft_outdated_pinned_skill_count > 0) AS agents_with_outdated_pins,
  sum(draft_skill_count) AS total_attached_skills,
  sum(draft_pinned_skill_count) AS total_pinned_skills,
  sum(draft_outdated_pinned_skill_count) AS total_outdated_pinned_skills
FROM latest_draft_state
```
