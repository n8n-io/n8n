# agent_model_comparison_run

## Description

<details>
<summary><strong>Table Definition</strong></summary>

```sql
CREATE TABLE "agent_model_comparison_run" ("id" varchar PRIMARY KEY NOT NULL, "comparisonId" varchar NOT NULL, "goldCaseId" varchar, "originalThreadId" varchar(128) NOT NULL, "caseTitle" text NOT NULL, "modelKey" varchar(512) NOT NULL, "model" varchar(255) NOT NULL, "isBaseline" boolean NOT NULL DEFAULT (false), "repeatIndex" integer NOT NULL, "status" varchar(16) NOT NULL, "stopReason" varchar(32), "sessionId" varchar(128), "verdict" varchar(16), "verdictReason" text, "costUsd" real, "promptTokens" integer, "completionTokens" integer, "totalTokens" integer, "latencyMs" integer, "turns" integer NOT NULL DEFAULT (0), "readsRecorded" integer NOT NULL DEFAULT (0), "readsServed" integer NOT NULL DEFAULT (0), "deviations" integer NOT NULL DEFAULT (0), "judgeCostUsd" real, "error" text, "startedAt" datetime(3), "finishedAt" datetime(3), "createdAt" datetime(3) NOT NULL DEFAULT (STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW')), "updatedAt" datetime(3) NOT NULL DEFAULT (STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW')), "goal" TEXT, "userMessages" TEXT, CONSTRAINT "CHK_agent_model_comparison_run_status" CHECK ("status" IN ('queued', 'running', 'completed', 'failed', 'cancelled')), CONSTRAINT "CHK_agent_model_comparison_run_verdict" CHECK ("verdict" IN ('achieved', 'not_achieved', 'inconclusive')), CONSTRAINT "FK_6c6cbb249661b77c3093066f05a" FOREIGN KEY ("comparisonId") REFERENCES "agent_model_comparison" ("id") ON DELETE CASCADE, CONSTRAINT "FK_68e92a5ef884b50dc612d4d9edc" FOREIGN KEY ("goldCaseId") REFERENCES "agent_gold_case" ("id") ON DELETE SET NULL)
```

</details>

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| caseTitle | TEXT |  | false |  |  |  |
| comparisonId | varchar |  | false |  | [agent_model_comparison](agent_model_comparison.md) |  |
| completionTokens | INTEGER |  | true |  |  |  |
| costUsd | REAL |  | true |  |  |  |
| createdAt | datetime(3) | STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW') | false |  |  |  |
| deviations | INTEGER | 0 | false |  |  |  |
| error | TEXT |  | true |  |  |  |
| finishedAt | datetime(3) |  | true |  |  |  |
| goal | TEXT |  | true |  |  |  |
| goldCaseId | varchar |  | true |  | [agent_gold_case](agent_gold_case.md) |  |
| id | varchar |  | false |  |  |  |
| isBaseline | boolean | false | false |  |  |  |
| judgeCostUsd | REAL |  | true |  |  |  |
| latencyMs | INTEGER |  | true |  |  |  |
| model | varchar(255) |  | false |  |  |  |
| modelKey | varchar(512) |  | false |  |  |  |
| originalThreadId | varchar(128) |  | false |  |  |  |
| promptTokens | INTEGER |  | true |  |  |  |
| readsRecorded | INTEGER | 0 | false |  |  |  |
| readsServed | INTEGER | 0 | false |  |  |  |
| repeatIndex | INTEGER |  | false |  |  |  |
| sessionId | varchar(128) |  | true |  |  |  |
| startedAt | datetime(3) |  | true |  |  |  |
| status | varchar(16) |  | false |  |  |  |
| stopReason | varchar(32) |  | true |  |  |  |
| totalTokens | INTEGER |  | true |  |  |  |
| turns | INTEGER | 0 | false |  |  |  |
| updatedAt | datetime(3) | STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW') | false |  |  |  |
| userMessages | TEXT |  | true |  |  |  |
| verdict | varchar(16) |  | true |  |  |  |
| verdictReason | TEXT |  | true |  |  |  |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| - | CHECK | CHECK ("status" IN ('queued', 'running', 'completed', 'failed', 'cancelled')) |
| - | CHECK | CHECK ("verdict" IN ('achieved', 'not_achieved', 'inconclusive')) |
| - (Foreign key ID: 0) | FOREIGN KEY | FOREIGN KEY (goldCaseId) REFERENCES agent_gold_case (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE |
| - (Foreign key ID: 1) | FOREIGN KEY | FOREIGN KEY (comparisonId) REFERENCES agent_model_comparison (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| id | PRIMARY KEY | PRIMARY KEY (id) |
| sqlite_autoindex_agent_model_comparison_run_1 | PRIMARY KEY | PRIMARY KEY (id) |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_68e92a5ef884b50dc612d4d9ed | CREATE INDEX "IDX_68e92a5ef884b50dc612d4d9ed" ON "agent_model_comparison_run" ("goldCaseId")  |
| IDX_6c6cbb249661b77c3093066f05 | CREATE INDEX "IDX_6c6cbb249661b77c3093066f05" ON "agent_model_comparison_run" ("comparisonId")  |
| sqlite_autoindex_agent_model_comparison_run_1 | PRIMARY KEY (id) |

## Relations

```mermaid
erDiagram

"agent_model_comparison_run" }o--|| "agent_model_comparison" : "FOREIGN KEY (comparisonId) REFERENCES agent_model_comparison (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"agent_model_comparison_run" }o--o| "agent_gold_case" : "FOREIGN KEY (goldCaseId) REFERENCES agent_gold_case (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE"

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
"agent_gold_case" {
  varchar_36_ agentId FK
  datetime_3_ createdAt
  varchar createdBy FK
  TEXT goal
  varchar id PK
  varchar_16_ state
  varchar_128_ threadId
  datetime_3_ updatedAt
  TEXT userMessages
}
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
