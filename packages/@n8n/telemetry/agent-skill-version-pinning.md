# Agent Skill version pinning telemetry

This document defines the adoption denominator, rollout boundary, coverage limits, and reproducible PostHog HogQL queries for Skill version pinning in persisted Agents (CONTEXT-645).

For full event names, property schemas, and field descriptions, see `src/events/agents.ts` or run `pnpm --filter @n8n/telemetry catalog`.

## Events

### `Agent skill version changed`

Fires on the backend after a database transaction commits a change to how an attached Skill selects its version in an Agent draft (`agent_skill_dependency`).

- Emits once for each affected Skill.
- Failed requests, rolled-back transactions, and unchanged requests emit nothing.
- Attaching a Skill that follows latest, removing a Skill, and storing automatic pins in saved Agent versions (`agent_version_skill_dependency`) emit nothing.
- Carries `user_id`, so both RudderStack (BigQuery) and PostHog receive the event.
- Filter `origin = 'explicit'` to separate deliberate version selection from `agent_restore` (restoring an Agent version) and `skill_edit_unpin` (automatic unpin when editing a Skill pinned to latest).
- Payloads contain IDs, enums, booleans, and version numbers only. They never contain Skill names, descriptions, instructions, or file contents.

### Aggregate draft pin state on Agent lifecycle events

The nine existing backend Agent lifecycle events (`User`, `Builder`, and `MCP` × `created`, `modified`, and `published agent`) carry three optional draft pin-count properties (`draft_skill_count`, `draft_pinned_skill_count`, and `draft_outdated_pinned_skill_count`), including `0`.

- Counts reflect draft references in `agent_skill_dependency` only and never count automatic pins in saved Agent versions.
- On publish events, `skill_count` describes the published Agent version, while the `draft_*` fields describe the Agent draft.
- All three fields are absent on rows before CONTEXT-645 and when a pinned-Skill version lookup (or draft Skill ref read on publish) fails.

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
  - Excludes self-hosted instances with diagnostics disabled and PostHog internal/test accounts (`filterTestAccounts: true`, applied via `{filters}`).
  - Does not estimate historical pinning usage before rollout.

## Reproducible PostHog HogQL queries

Set the UTC date range to start on or after the CONTEXT-645 rollout date and enable `filterTestAccounts: true`. Every `FROM events WHERE` block includes `AND {filters}` so PostHog applies the configured internal/test account exclusion.

### 1. Version-change actions and origin breakdown

Filter `properties.origin = 'explicit'` for deliberate version selection, or inspect all origins (`explicit`, `agent_restore`, `skill_edit_unpin`) together.

```sql
SELECT
  properties.origin AS origin,
  properties.action AS action,
  properties.surface AS surface,
  properties.is_older_than_latest AS is_older_than_latest,
  count() AS event_count,
  count(DISTINCT distinct_id) AS distinct_users,
  count(DISTINCT properties.agent_id) AS distinct_agents
FROM events
WHERE event = 'Agent skill version changed'
  AND timestamp >= toDateTime('{start_utc}')
  AND timestamp < toDateTime('{end_utc}')
  AND {filters}
GROUP BY origin, action, surface, is_older_than_latest
ORDER BY origin, action, surface, is_older_than_latest
```

### 2. Adoption rate and latest observed draft pin state

Combines the eligible user/Agent adoption denominator with the latest observed draft pin snapshot per Agent.

```sql
WITH lifecycle_events AS (
  SELECT
    distinct_id,
    properties.agent_id AS agent_id,
    timestamp,
    uuid,
    toInt64OrNull(toString(properties.draft_skill_count)) AS draft_skill_count,
    toInt64OrNull(toString(properties.draft_pinned_skill_count)) AS draft_pinned_skill_count,
    toInt64OrNull(toString(properties.draft_outdated_pinned_skill_count)) AS draft_outdated_pinned_skill_count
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
    AND {filters}
),
eligible AS (
  SELECT
    distinct_id,
    agent_id
  FROM lifecycle_events
  WHERE draft_skill_count > 0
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
    AND {filters}
),
latest_events AS (
  SELECT
    agent_id,
    argMax(
      tuple(
        draft_skill_count,
        draft_pinned_skill_count,
        draft_outdated_pinned_skill_count
      ),
      tuple(timestamp, toString(uuid))
    ) AS latest_counts
  FROM lifecycle_events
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
  (SELECT count(DISTINCT distinct_id) FROM eligible) AS eligible_users,
  (SELECT count(DISTINCT distinct_id) FROM explicit_pinners) AS explicit_pinning_users,
  (SELECT count(DISTINCT agent_id) FROM eligible) AS eligible_agents,
  (SELECT count(DISTINCT agent_id) FROM explicit_pinners) AS explicit_pinning_agents,
  count() AS observed_agents,
  countIf(draft_skill_count > 0) AS agents_with_skills,
  countIf(draft_pinned_skill_count > 0) AS agents_with_pinned_skills,
  countIf(draft_outdated_pinned_skill_count > 0) AS agents_with_outdated_pins,
  sum(draft_skill_count) AS total_attached_skills,
  sum(draft_pinned_skill_count) AS total_pinned_skills,
  sum(draft_outdated_pinned_skill_count) AS total_outdated_pinned_skills
FROM latest_draft_state
```
