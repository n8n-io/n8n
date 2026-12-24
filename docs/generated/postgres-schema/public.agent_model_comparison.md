# public.agent_model_comparison

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| agentId | varchar(36) |  | false |  | [public.agents](public.agents.md) |  |
| baseline | json |  | false |  |  | Model and credential of the agent at the start |
| candidateStartedAt | json |  | true |  |  | For each candidate model key, the ISO time that its first run started. A replay does not change it |
| createdAt | timestamp(3) with time zone | CURRENT_TIMESTAMP(3) | false |  |  |  |
| createdBy | uuid |  | true |  | [public.user](public.user.md) |  |
| error | text |  | true |  |  |  |
| finishedAt | timestamp(3) with time zone |  | true |  |  |  |
| id | uuid |  | false | [public.agent_model_comparison_recording](public.agent_model_comparison_recording.md) [public.agent_model_comparison_run](public.agent_model_comparison_run.md) |  | UUIDv7, made by the application |
| models | json |  | false |  |  | The candidate models: a list of model and credential |
| repeats | integer |  | false |  |  |  |
| replayedAt | timestamp(3) with time zone |  | true |  |  | When a user last replayed the comparison. NULL when never |
| skipped | json |  | true |  |  | The gold cases left out, with the reason. NULL when none |
| spendCapUsd | double precision |  | true |  |  | The cap of a scheduled check. NULL for a manual one |
| startedAt | timestamp(3) with time zone |  | true |  |  |  |
| status | varchar(16) |  | false |  |  | queued, running, completed, failed or cancelled |
| trigger | varchar(16) | 'manual'::character varying | false |  |  | manual, or schedule for a scheduled quality check |
| updatedAt | timestamp(3) with time zone | CURRENT_TIMESTAMP(3) | false |  |  |  |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| CHK_agent_model_comparison_status | CHECK | CHECK (((status)::text = ANY ((ARRAY['queued'::character varying, 'running'::character varying, 'completed'::character varying, 'failed'::character varying, 'cancelled'::character varying])::text[]))) |
| FK_485b182008cb577768e61345a02 | FOREIGN KEY | FOREIGN KEY ("agentId") REFERENCES agents(id) ON DELETE CASCADE |
| FK_7db618bb3d964275a9e8925a9d5 | FOREIGN KEY | FOREIGN KEY ("createdBy") REFERENCES "user"(id) ON DELETE SET NULL |
| PK_dae6f2739e85aba9deac9a9f888 | PRIMARY KEY | PRIMARY KEY (id) |
| agent_model_comparison_agentId_not_null | n | NOT NULL "agentId" |
| agent_model_comparison_baseline_not_null | n | NOT NULL baseline |
| agent_model_comparison_createdAt_not_null | n | NOT NULL "createdAt" |
| agent_model_comparison_id_not_null | n | NOT NULL id |
| agent_model_comparison_models_not_null | n | NOT NULL models |
| agent_model_comparison_repeats_not_null | n | NOT NULL repeats |
| agent_model_comparison_status_not_null | n | NOT NULL status |
| agent_model_comparison_trigger_not_null | n | NOT NULL trigger |
| agent_model_comparison_updatedAt_not_null | n | NOT NULL "updatedAt" |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_485b182008cb577768e61345a0 | CREATE INDEX "IDX_485b182008cb577768e61345a0" ON public.agent_model_comparison USING btree ("agentId") |
| PK_dae6f2739e85aba9deac9a9f888 | CREATE UNIQUE INDEX "PK_dae6f2739e85aba9deac9a9f888" ON public.agent_model_comparison USING btree (id) |

## Relations

```mermaid
erDiagram

"public.agent_model_comparison" }o--|| "public.agents" : "FOREIGN KEY (#quot;agentId#quot;) REFERENCES agents(id) ON DELETE CASCADE"
"public.agent_model_comparison" }o--o| "public.user" : "FOREIGN KEY (#quot;createdBy#quot;) REFERENCES #quot;user#quot;(id) ON DELETE SET NULL"
"public.agent_model_comparison_recording" }o--|| "public.agent_model_comparison" : "FOREIGN KEY (#quot;comparisonId#quot;) REFERENCES agent_model_comparison(id) ON DELETE CASCADE"
"public.agent_model_comparison_run" }o--|| "public.agent_model_comparison" : "FOREIGN KEY (#quot;comparisonId#quot;) REFERENCES agent_model_comparison(id) ON DELETE CASCADE"

"public.agent_model_comparison" {
  varchar_36_ agentId FK
  json baseline
  json candidateStartedAt
  timestamp_3__with_time_zone createdAt
  uuid createdBy FK
  text error
  timestamp_3__with_time_zone finishedAt
  uuid id
  json models
  integer repeats
  timestamp_3__with_time_zone replayedAt
  json skipped
  double_precision spendCapUsd
  timestamp_3__with_time_zone startedAt
  varchar_16_ status
  varchar_16_ trigger
  timestamp_3__with_time_zone updatedAt
}
"public.agents" {
  varchar_36_ activeVersionId FK
  varchar_36_ approvalWorkflowId FK
  boolean availableInMCP
  boolean collectTraces
  timestamp_3__with_time_zone createdAt
  varchar_36_ id
  uuid identityId FK
  json integrations
  boolean isArchived
  varchar_128_ name
  varchar_36_ parentFolderId FK
  varchar_255_ projectId FK
  integer publicationRevision
  integer revision
  integer runtimeRevision
  json schema
  varchar_16_ scope
  timestamp_3__with_time_zone setupCompletedAt
  json skills
  json tools
  timestamp_3__with_time_zone updatedAt
  varchar_36_ versionId
}
"public.user" {
  uuid analyticsUserId
  timestamp_3__with_time_zone createdAt
  boolean disabled
  varchar_255_ email
  varchar_32_ firstName
  uuid id
  varchar_16_ kind
  date lastActiveAt
  varchar_32_ lastName
  boolean mfaEnabled
  text mfaRecoveryCodes
  text mfaSecret
  varchar_255_ password
  json personalizationAnswers
  varchar_128_ roleSlug FK
  integer sessionGeneration
  json settings
  timestamp_3__with_time_zone updatedAt
}
"public.agent_model_comparison_recording" {
  uuid comparisonId FK
  timestamp_3__with_time_zone createdAt
  json entries
  uuid goldCaseId FK
  integer readCount
}
"public.agent_model_comparison_run" {
  text caseTitle
  uuid comparisonId FK
  integer completionTokens
  double_precision costUsd
  timestamp_3__with_time_zone createdAt
  integer deviations
  text error
  timestamp_3__with_time_zone finishedAt
  text goal
  uuid goldCaseId FK
  uuid id
  boolean isBaseline
  double_precision judgeCostUsd
  integer latencyMs
  varchar_255_ model
  varchar_512_ modelKey
  varchar_128_ originalThreadId
  integer promptTokens
  integer readsRecorded
  integer readsServed
  integer repeatIndex
  varchar_128_ sessionId
  timestamp_3__with_time_zone startedAt
  varchar_16_ status
  varchar_32_ stopReason
  integer totalTokens
  integer turns
  timestamp_3__with_time_zone updatedAt
  json userMessages
  varchar_16_ verdict
  text verdictReason
}
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
