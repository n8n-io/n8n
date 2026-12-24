# public.agent_gold_case

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| agentId | varchar(36) |  | false |  | [public.agents](public.agents.md) |  |
| createdAt | timestamp(3) with time zone | CURRENT_TIMESTAMP(3) | false |  |  |  |
| createdBy | uuid |  | true |  | [public.user](public.user.md) |  |
| goal | text |  | true |  |  | What the user wanted. Found at the first comparison |
| id | uuid |  | false | [public.agent_model_comparison_recording](public.agent_model_comparison_recording.md) [public.agent_model_comparison_run](public.agent_model_comparison_run.md) |  | UUIDv7, made by the application |
| source | varchar(16) | 'manual'::character varying | false |  |  | manual: a user marked the session. automatic: n8n picked it |
| state | varchar(16) |  | false |  |  | Empty is no row. Rejected means that the user removed the gold case |
| threadId | varchar(128) |  | false |  |  | The original session. No foreign key: the session can be deleted and the gold case stays |
| updatedAt | timestamp(3) with time zone | CURRENT_TIMESTAMP(3) | false |  |  |  |
| userMessages | json |  | false |  |  | The user messages of the session, in order |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| CHK_agent_gold_case_source | CHECK | CHECK (((source)::text = ANY ((ARRAY['manual'::character varying, 'automatic'::character varying])::text[]))) |
| CHK_agent_gold_case_state | CHECK | CHECK (((state)::text = ANY ((ARRAY['gold'::character varying, 'rejected'::character varying])::text[]))) |
| FK_a5f6c8d2f9cf3fe1e884d2d3442 | FOREIGN KEY | FOREIGN KEY ("createdBy") REFERENCES "user"(id) ON DELETE SET NULL |
| FK_e556f128f7738dbc82a26d8b3ac | FOREIGN KEY | FOREIGN KEY ("agentId") REFERENCES agents(id) ON DELETE CASCADE |
| PK_2b5c1407ac0ba85924ea6ba9a47 | PRIMARY KEY | PRIMARY KEY (id) |
| agent_gold_case_agentId_not_null | n | NOT NULL "agentId" |
| agent_gold_case_createdAt_not_null | n | NOT NULL "createdAt" |
| agent_gold_case_id_not_null | n | NOT NULL id |
| agent_gold_case_source_not_null | n | NOT NULL source |
| agent_gold_case_state_not_null | n | NOT NULL state |
| agent_gold_case_threadId_not_null | n | NOT NULL "threadId" |
| agent_gold_case_updatedAt_not_null | n | NOT NULL "updatedAt" |
| agent_gold_case_userMessages_not_null | n | NOT NULL "userMessages" |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_e039cb069c3deeef9d75c1f2e2 | CREATE UNIQUE INDEX "IDX_e039cb069c3deeef9d75c1f2e2" ON public.agent_gold_case USING btree ("agentId", "threadId") |
| PK_2b5c1407ac0ba85924ea6ba9a47 | CREATE UNIQUE INDEX "PK_2b5c1407ac0ba85924ea6ba9a47" ON public.agent_gold_case USING btree (id) |

## Relations

```mermaid
erDiagram

"public.agent_gold_case" }o--|| "public.agents" : "FOREIGN KEY (#quot;agentId#quot;) REFERENCES agents(id) ON DELETE CASCADE"
"public.agent_gold_case" }o--o| "public.user" : "FOREIGN KEY (#quot;createdBy#quot;) REFERENCES #quot;user#quot;(id) ON DELETE SET NULL"
"public.agent_model_comparison_recording" }o--|| "public.agent_gold_case" : "FOREIGN KEY (#quot;goldCaseId#quot;) REFERENCES agent_gold_case(id) ON DELETE CASCADE"
"public.agent_model_comparison_run" }o--o| "public.agent_gold_case" : "FOREIGN KEY (#quot;goldCaseId#quot;) REFERENCES agent_gold_case(id) ON DELETE SET NULL"

"public.agent_gold_case" {
  varchar_36_ agentId FK
  timestamp_3__with_time_zone createdAt
  uuid createdBy FK
  text goal
  uuid id
  varchar_16_ source
  varchar_16_ state
  varchar_128_ threadId
  timestamp_3__with_time_zone updatedAt
  json userMessages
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
  varchar_16_ verdict
  text verdictReason
}
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
