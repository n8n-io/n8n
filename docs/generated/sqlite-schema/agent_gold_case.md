# agent_gold_case

## Description

<details>
<summary><strong>Table Definition</strong></summary>

```sql
CREATE TABLE "agent_gold_case" ("id" varchar PRIMARY KEY NOT NULL, "agentId" varchar(36) NOT NULL, "threadId" varchar(128) NOT NULL, "state" varchar(16) NOT NULL, "userMessages" text NOT NULL, "goal" text, "createdBy" varchar, "createdAt" datetime(3) NOT NULL DEFAULT (STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW')), "updatedAt" datetime(3) NOT NULL DEFAULT (STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW')), "source" varchar(16) NOT NULL DEFAULT ('manual'), CONSTRAINT "CHK_agent_gold_case_state" CHECK (("state" IN ('gold', 'rejected'))), CONSTRAINT "CHK_agent_gold_case_source" CHECK ("source" IN ('manual', 'automatic')), CONSTRAINT "FK_a5f6c8d2f9cf3fe1e884d2d3442" FOREIGN KEY ("createdBy") REFERENCES "user" ("id") ON DELETE SET NULL ON UPDATE NO ACTION, CONSTRAINT "FK_e556f128f7738dbc82a26d8b3ac" FOREIGN KEY ("agentId") REFERENCES "agents" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)
```

</details>

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| agentId | varchar(36) |  | false |  | [agents](agents.md) |  |
| createdAt | datetime(3) | STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW') | false |  |  |  |
| createdBy | varchar |  | true |  | [user](user.md) |  |
| goal | TEXT |  | true |  |  |  |
| id | varchar |  | false | [agent_model_comparison_recording](agent_model_comparison_recording.md) [agent_model_comparison_run](agent_model_comparison_run.md) |  |  |
| source | varchar(16) | 'manual' | false |  |  |  |
| state | varchar(16) |  | false |  |  |  |
| threadId | varchar(128) |  | false |  |  |  |
| updatedAt | datetime(3) | STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW') | false |  |  |  |
| userMessages | TEXT |  | false |  |  |  |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| - | CHECK | CHECK (("state" IN ('gold', 'rejected'))) |
| - | CHECK | CHECK ("source" IN ('manual', 'automatic')) |
| - (Foreign key ID: 0) | FOREIGN KEY | FOREIGN KEY (agentId) REFERENCES agents (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| - (Foreign key ID: 1) | FOREIGN KEY | FOREIGN KEY (createdBy) REFERENCES user (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE |
| id | PRIMARY KEY | PRIMARY KEY (id) |
| sqlite_autoindex_agent_gold_case_1 | PRIMARY KEY | PRIMARY KEY (id) |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_e039cb069c3deeef9d75c1f2e2 | CREATE UNIQUE INDEX "IDX_e039cb069c3deeef9d75c1f2e2" ON "agent_gold_case" ("agentId", "threadId")  |
| sqlite_autoindex_agent_gold_case_1 | PRIMARY KEY (id) |

## Relations

```mermaid
erDiagram

"agent_gold_case" }o--|| "agents" : "FOREIGN KEY (agentId) REFERENCES agents (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"agent_gold_case" }o--o| "user" : "FOREIGN KEY (createdBy) REFERENCES user (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE"
"agent_model_comparison_recording" |o--|| "agent_gold_case" : "FOREIGN KEY (goldCaseId) REFERENCES agent_gold_case (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"agent_model_comparison_run" }o--o| "agent_gold_case" : "FOREIGN KEY (goldCaseId) REFERENCES agent_gold_case (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE"

"agent_gold_case" {
  varchar_36_ agentId FK
  datetime_3_ createdAt
  varchar createdBy FK
  TEXT goal
  varchar id PK
  varchar_16_ source
  varchar_16_ state
  varchar_128_ threadId
  datetime_3_ updatedAt
  TEXT userMessages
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
  varchar_16_ verdict
  TEXT verdictReason
}
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
