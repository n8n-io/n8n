# agent_model_comparison

## Description

<details>
<summary><strong>Table Definition</strong></summary>

```sql
CREATE TABLE "agent_model_comparison" ("id" varchar PRIMARY KEY NOT NULL, "agentId" varchar(36) NOT NULL, "createdBy" varchar, "status" varchar(16) NOT NULL, "baseline" text NOT NULL, "models" text NOT NULL, "skipped" text, "repeats" integer NOT NULL, "error" text, "startedAt" datetime(3), "finishedAt" datetime(3), "createdAt" datetime(3) NOT NULL DEFAULT (STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW')), "updatedAt" datetime(3) NOT NULL DEFAULT (STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW')), "trigger" varchar(16) NOT NULL DEFAULT ('manual'), "spendCapUsd" real, "replayedAt" datetime(3), "candidateStartedAt" TEXT, CONSTRAINT "CHK_agent_model_comparison_status" CHECK (("status" IN ('queued', 'running', 'completed', 'failed', 'cancelled'))), CONSTRAINT "FK_7db618bb3d964275a9e8925a9d5" FOREIGN KEY ("createdBy") REFERENCES "user" ("id") ON DELETE SET NULL ON UPDATE NO ACTION, CONSTRAINT "FK_485b182008cb577768e61345a02" FOREIGN KEY ("agentId") REFERENCES "agents" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)
```

</details>

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| agentId | varchar(36) |  | false |  | [agents](agents.md) |  |
| baseline | TEXT |  | false |  |  |  |
| candidateStartedAt | TEXT |  | true |  |  |  |
| createdAt | datetime(3) | STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW') | false |  |  |  |
| createdBy | varchar |  | true |  | [user](user.md) |  |
| error | TEXT |  | true |  |  |  |
| finishedAt | datetime(3) |  | true |  |  |  |
| id | varchar |  | false | [agent_model_comparison_recording](agent_model_comparison_recording.md) [agent_model_comparison_run](agent_model_comparison_run.md) |  |  |
| models | TEXT |  | false |  |  |  |
| repeats | INTEGER |  | false |  |  |  |
| replayedAt | datetime(3) |  | true |  |  |  |
| skipped | TEXT |  | true |  |  |  |
| spendCapUsd | REAL |  | true |  |  |  |
| startedAt | datetime(3) |  | true |  |  |  |
| status | varchar(16) |  | false |  |  |  |
| trigger | varchar(16) | 'manual' | false |  |  |  |
| updatedAt | datetime(3) | STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW') | false |  |  |  |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| - | CHECK | CHECK (("status" IN ('queued', 'running', 'completed', 'failed', 'cancelled'))) |
| - (Foreign key ID: 0) | FOREIGN KEY | FOREIGN KEY (agentId) REFERENCES agents (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| - (Foreign key ID: 1) | FOREIGN KEY | FOREIGN KEY (createdBy) REFERENCES user (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE |
| id | PRIMARY KEY | PRIMARY KEY (id) |
| sqlite_autoindex_agent_model_comparison_1 | PRIMARY KEY | PRIMARY KEY (id) |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_485b182008cb577768e61345a0 | CREATE INDEX "IDX_485b182008cb577768e61345a0" ON "agent_model_comparison" ("agentId")  |
| sqlite_autoindex_agent_model_comparison_1 | PRIMARY KEY (id) |

## Relations

```mermaid
erDiagram

"agent_model_comparison" }o--|| "agents" : "FOREIGN KEY (agentId) REFERENCES agents (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"agent_model_comparison" }o--o| "user" : "FOREIGN KEY (createdBy) REFERENCES user (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE"
"agent_model_comparison_recording" |o--|| "agent_model_comparison" : "FOREIGN KEY (comparisonId) REFERENCES agent_model_comparison (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"agent_model_comparison_run" }o--|| "agent_model_comparison" : "FOREIGN KEY (comparisonId) REFERENCES agent_model_comparison (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"

"agent_model_comparison" {
  varchar_36_ agentId FK
  TEXT baseline
  TEXT candidateStartedAt
  datetime_3_ createdAt
  varchar createdBy FK
  TEXT error
  datetime_3_ finishedAt
  varchar id PK
  TEXT models
  INTEGER repeats
  datetime_3_ replayedAt
  TEXT skipped
  REAL spendCapUsd
  datetime_3_ startedAt
  varchar_16_ status
  varchar_16_ trigger
  datetime_3_ updatedAt
}
"agents" {
  varchar_36_ activeVersionId FK
  varchar_36_ approvalWorkflowId FK
  boolean availableInMCP
  BOOLEAN collectTraces
  datetime_3_ createdAt
  varchar_36_ id PK
  varchar identityId FK
  TEXT integrations
  boolean isArchived
  varchar_128_ name
  varchar_36_ parentFolderId FK
  varchar_255_ projectId FK
  INTEGER publicationRevision
  INTEGER revision
  INTEGER runtimeRevision
  TEXT schema
  varchar_16_ scope
  datetime_3_ setupCompletedAt
  TEXT skills
  TEXT tools
  datetime_3_ updatedAt
  varchar_36_ versionId
}
"user" {
  VARCHAR_36_ analyticsUserId
  datetime_3_ createdAt
  boolean disabled
  varchar_255_ email
  varchar_32_ firstName
  varchar id PK
  VARCHAR_16_ kind
  date lastActiveAt
  varchar_32_ lastName
  boolean mfaEnabled
  TEXT mfaRecoveryCodes
  TEXT mfaSecret
  varchar password
  TEXT personalizationAnswers
  varchar_128_ roleSlug FK
  INTEGER sessionGeneration
  TEXT settings
  datetime_3_ updatedAt
}
"agent_model_comparison_recording" {
  varchar comparisonId PK
  datetime_3_ createdAt
  TEXT entries
  varchar goldCaseId PK
  INTEGER readCount
}
"agent_model_comparison_run" {
  TEXT caseTitle
  varchar comparisonId FK
  INTEGER completionTokens
  REAL costUsd
  datetime_3_ createdAt
  INTEGER deviations
  TEXT error
  datetime_3_ finishedAt
  TEXT goal
  varchar goldCaseId FK
  varchar id PK
  boolean isBaseline
  REAL judgeCostUsd
  INTEGER latencyMs
  varchar_255_ model
  varchar_512_ modelKey
  varchar_128_ originalThreadId
  INTEGER promptTokens
  INTEGER readsRecorded
  INTEGER readsServed
  INTEGER repeatIndex
  varchar_128_ sessionId
  datetime_3_ startedAt
  varchar_16_ status
  varchar_32_ stopReason
  INTEGER totalTokens
  INTEGER turns
  datetime_3_ updatedAt
  TEXT userMessages
  varchar_16_ verdict
  TEXT verdictReason
}
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
