# public.agent_model_comparison_run

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| caseTitle | text |  | false |  |  | The first user message, kept for the report |
| comparisonId | uuid |  | false |  | [public.agent_model_comparison](public.agent_model_comparison.md) |  |
| completionTokens | integer |  | true |  |  |  |
| costUsd | double precision |  | true |  |  | NULL when a usage row has no price |
| createdAt | timestamp(3) with time zone | CURRENT_TIMESTAMP(3) | false |  |  |  |
| deviations | integer | 0 | false |  |  |  |
| error | text |  | true |  |  |  |
| finishedAt | timestamp(3) with time zone |  | true |  |  |  |
| goal | text |  | true |  |  | The goal the run was judged against, saved when the comparison started |
| goldCaseId | uuid |  | true |  | [public.agent_gold_case](public.agent_gold_case.md) | NULL after the user removes the gold case |
| id | uuid |  | false |  |  | UUIDv7, made by the application |
| isBaseline | boolean | false | false |  |  |  |
| judgeCostUsd | double precision |  | true |  |  | Cost of the goal check and the simulated user |
| latencyMs | integer |  | true |  |  |  |
| model | varchar(255) |  | false |  |  |  |
| modelKey | varchar(512) |  | false |  |  | model@credentialId |
| originalThreadId | varchar(128) |  | false |  |  | The session of the gold case. No foreign key: the session can be deleted and the report stays |
| promptTokens | integer |  | true |  |  |  |
| readsRecorded | integer | 0 | false |  |  |  |
| readsServed | integer | 0 | false |  |  |  |
| repeatIndex | integer |  | false |  |  |  |
| sessionId | varchar(128) |  | true |  |  | The replayed session. No foreign key: the session can be deleted and the report stays |
| startedAt | timestamp(3) with time zone |  | true |  |  |  |
| status | varchar(16) |  | false |  |  | queued, running, completed, failed or cancelled |
| stopReason | varchar(32) |  | true |  |  |  |
| totalTokens | integer |  | true |  |  |  |
| turns | integer | 0 | false |  |  |  |
| updatedAt | timestamp(3) with time zone | CURRENT_TIMESTAMP(3) | false |  |  |  |
| userMessages | json |  | true |  |  | The user messages the run was given, saved when the comparison started |
| verdict | varchar(16) |  | true |  |  | achieved, not_achieved or inconclusive. NULL when the goal check did not run |
| verdictReason | text |  | true |  |  |  |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| CHK_agent_model_comparison_run_status | CHECK | CHECK (((status)::text = ANY ((ARRAY['queued'::character varying, 'running'::character varying, 'completed'::character varying, 'failed'::character varying, 'cancelled'::character varying])::text[]))) |
| CHK_agent_model_comparison_run_verdict | CHECK | CHECK (((verdict)::text = ANY ((ARRAY['achieved'::character varying, 'not_achieved'::character varying, 'inconclusive'::character varying])::text[]))) |
| FK_68e92a5ef884b50dc612d4d9edc | FOREIGN KEY | FOREIGN KEY ("goldCaseId") REFERENCES agent_gold_case(id) ON DELETE SET NULL |
| FK_6c6cbb249661b77c3093066f05a | FOREIGN KEY | FOREIGN KEY ("comparisonId") REFERENCES agent_model_comparison(id) ON DELETE CASCADE |
| PK_0a30761502f43836a068ed5fecd | PRIMARY KEY | PRIMARY KEY (id) |
| agent_model_comparison_run_caseTitle_not_null | n | NOT NULL "caseTitle" |
| agent_model_comparison_run_comparisonId_not_null | n | NOT NULL "comparisonId" |
| agent_model_comparison_run_createdAt_not_null | n | NOT NULL "createdAt" |
| agent_model_comparison_run_deviations_not_null | n | NOT NULL deviations |
| agent_model_comparison_run_id_not_null | n | NOT NULL id |
| agent_model_comparison_run_isBaseline_not_null | n | NOT NULL "isBaseline" |
| agent_model_comparison_run_modelKey_not_null | n | NOT NULL "modelKey" |
| agent_model_comparison_run_model_not_null | n | NOT NULL model |
| agent_model_comparison_run_originalThreadId_not_null | n | NOT NULL "originalThreadId" |
| agent_model_comparison_run_readsRecorded_not_null | n | NOT NULL "readsRecorded" |
| agent_model_comparison_run_readsServed_not_null | n | NOT NULL "readsServed" |
| agent_model_comparison_run_repeatIndex_not_null | n | NOT NULL "repeatIndex" |
| agent_model_comparison_run_status_not_null | n | NOT NULL status |
| agent_model_comparison_run_turns_not_null | n | NOT NULL turns |
| agent_model_comparison_run_updatedAt_not_null | n | NOT NULL "updatedAt" |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_68e92a5ef884b50dc612d4d9ed | CREATE INDEX "IDX_68e92a5ef884b50dc612d4d9ed" ON public.agent_model_comparison_run USING btree ("goldCaseId") |
| IDX_6c6cbb249661b77c3093066f05 | CREATE INDEX "IDX_6c6cbb249661b77c3093066f05" ON public.agent_model_comparison_run USING btree ("comparisonId") |
| PK_0a30761502f43836a068ed5fecd | CREATE UNIQUE INDEX "PK_0a30761502f43836a068ed5fecd" ON public.agent_model_comparison_run USING btree (id) |

## Relations

```mermaid
erDiagram

"public.agent_model_comparison_run" }o--|| "public.agent_model_comparison" : "FOREIGN KEY (#quot;comparisonId#quot;) REFERENCES agent_model_comparison(id) ON DELETE CASCADE"
"public.agent_model_comparison_run" }o--o| "public.agent_gold_case" : "FOREIGN KEY (#quot;goldCaseId#quot;) REFERENCES agent_gold_case(id) ON DELETE SET NULL"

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
"public.agent_gold_case" {
  varchar_36_ agentId FK
  timestamp_3__with_time_zone createdAt
  uuid createdBy FK
  text goal
  uuid id
  varchar_16_ state
  varchar_128_ threadId
  timestamp_3__with_time_zone updatedAt
  json userMessages
}
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
