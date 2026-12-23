# agent_wakeup_timer

## Description

<details>
<summary><strong>Table Definition</strong></summary>

```sql
CREATE TABLE "agent_wakeup_timer" ("id" varchar PRIMARY KEY NOT NULL, "threadId" varchar(128), "agentId" varchar(36) NOT NULL, "projectId" varchar(36) NOT NULL, "resourceId" varchar(255) NOT NULL, "principalHash" varchar(128), "executionId" varchar(36), "wakeAt" datetime(3) NOT NULL, "reason" text NOT NULL, "mode" varchar(16) NOT NULL DEFAULT ('same_session'), "status" varchar(16) NOT NULL DEFAULT ('pending'), "metadata" text, "firedAt" datetime(3), "cancelledAt" datetime(3), "createdAt" datetime(3) NOT NULL DEFAULT (STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW')), "updatedAt" datetime(3) NOT NULL DEFAULT (STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW')), CONSTRAINT "CHK_agent_wakeup_timer_mode" CHECK ("mode" IN ('same_session', 'new_session')), CONSTRAINT "CHK_agent_wakeup_timer_status" CHECK ("status" IN ('pending', 'fired', 'cancelled')), CONSTRAINT "FK_f629023183bf6c635cb4536db57" FOREIGN KEY ("threadId") REFERENCES "agent_execution_threads" ("id") ON DELETE CASCADE, CONSTRAINT "FK_dceee6956ecdbf2e03b1ca80c55" FOREIGN KEY ("agentId") REFERENCES "agents" ("id") ON DELETE CASCADE, CONSTRAINT "FK_4667f23e4d7a5dc69c3227fe160" FOREIGN KEY ("projectId") REFERENCES "project" ("id") ON DELETE CASCADE, CONSTRAINT "FK_068074cc28226c59bd43188b279" FOREIGN KEY ("executionId") REFERENCES "agent_execution" ("id") ON DELETE SET NULL)
```

</details>

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| agentId | varchar(36) |  | false |  | [agents](agents.md) |  |
| cancelledAt | datetime(3) |  | true |  |  |  |
| createdAt | datetime(3) | STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW') | false |  |  |  |
| executionId | varchar(36) |  | true |  | [agent_execution](agent_execution.md) |  |
| firedAt | datetime(3) |  | true |  |  |  |
| id | varchar |  | false |  |  |  |
| metadata | TEXT |  | true |  |  |  |
| mode | varchar(16) | 'same_session' | false |  |  |  |
| principalHash | varchar(128) |  | true |  |  |  |
| projectId | varchar(36) |  | false |  | [project](project.md) |  |
| reason | TEXT |  | false |  |  |  |
| resourceId | varchar(255) |  | false |  |  |  |
| status | varchar(16) | 'pending' | false |  |  |  |
| threadId | varchar(128) |  | true |  | [agent_execution_threads](agent_execution_threads.md) |  |
| updatedAt | datetime(3) | STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW') | false |  |  |  |
| wakeAt | datetime(3) |  | false |  |  |  |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| - | CHECK | CHECK ("mode" IN ('same_session', 'new_session')) |
| - | CHECK | CHECK ("status" IN ('pending', 'fired', 'cancelled')) |
| - (Foreign key ID: 0) | FOREIGN KEY | FOREIGN KEY (executionId) REFERENCES agent_execution (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE |
| - (Foreign key ID: 1) | FOREIGN KEY | FOREIGN KEY (projectId) REFERENCES project (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| - (Foreign key ID: 2) | FOREIGN KEY | FOREIGN KEY (agentId) REFERENCES agents (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| - (Foreign key ID: 3) | FOREIGN KEY | FOREIGN KEY (threadId) REFERENCES agent_execution_threads (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| id | PRIMARY KEY | PRIMARY KEY (id) |
| sqlite_autoindex_agent_wakeup_timer_1 | PRIMARY KEY | PRIMARY KEY (id) |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_068074cc28226c59bd43188b27 | CREATE INDEX "IDX_068074cc28226c59bd43188b27" ON "agent_wakeup_timer" ("executionId")  |
| IDX_agent_wakeup_timer_wakeAt | CREATE INDEX "IDX_agent_wakeup_timer_wakeAt" ON "agent_wakeup_timer" ("wakeAt") WHERE "status" = 'pending' |
| IDX_b794b18ae3498d9a04b783044a | CREATE INDEX "IDX_b794b18ae3498d9a04b783044a" ON "agent_wakeup_timer" ("projectId", "status", "wakeAt")  |
| IDX_e35f091a38e7cea814fcd943f0 | CREATE INDEX "IDX_e35f091a38e7cea814fcd943f0" ON "agent_wakeup_timer" ("agentId", "status")  |
| IDX_fec4bb68912dbbf7087d26baa3 | CREATE INDEX "IDX_fec4bb68912dbbf7087d26baa3" ON "agent_wakeup_timer" ("threadId", "status", "wakeAt")  |
| sqlite_autoindex_agent_wakeup_timer_1 | PRIMARY KEY (id) |

## Relations

```mermaid
erDiagram

"agent_wakeup_timer" }o--|| "agents" : "FOREIGN KEY (agentId) REFERENCES agents (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"agent_wakeup_timer" }o--o| "agent_execution" : "FOREIGN KEY (executionId) REFERENCES agent_execution (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE"
"agent_wakeup_timer" }o--|| "project" : "FOREIGN KEY (projectId) REFERENCES project (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"agent_wakeup_timer" }o--o| "agent_execution_threads" : "FOREIGN KEY (threadId) REFERENCES agent_execution_threads (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"

"agent_wakeup_timer" {
  varchar_36_ agentId FK
  datetime_3_ cancelledAt
  datetime_3_ createdAt
  varchar_36_ executionId FK
  datetime_3_ firedAt
  varchar id PK
  TEXT metadata
  varchar_16_ mode
  varchar_128_ principalHash
  varchar_36_ projectId FK
  TEXT reason
  varchar_255_ resourceId
  varchar_16_ status
  varchar_128_ threadId FK
  datetime_3_ updatedAt
  datetime_3_ wakeAt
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
"agent_execution" {
  boolean acceptsSteering
  TEXT attachments
  TEXT author
  INTEGER cacheReadTokens
  INTEGER cacheWriteTokens
  INTEGER completionTokens
  REAL cost
  datetime_3_ createdAt
  INTEGER duration
  TEXT error
  TEXT failureSummary
  varchar_32_ finishReason
  varchar_64_ guardrailCode
  varchar_16_ hitlStatus
  varchar_36_ id PK
  varchar_255_ model
  varchar_64_ ownerKey
  varchar_36_ parentExecutionId FK
  INTEGER promptTokens
  varchar_32_ source
  datetime_3_ startedAt
  varchar_16_ status
  varchar_16_ stopRequest
  datetime_3_ stoppedAt
  varchar_2_ storedAt
  varchar_128_ threadId FK
  TEXT timeline
  INTEGER totalTokens
  datetime_3_ updatedAt
  TEXT userMessage
}
"project" {
  datetime_3_ createdAt
  varchar creatorId FK
  TEXT customTelemetryTags
  varchar_512_ description
  TEXT icon
  varchar_36_ id PK
  varchar_255_ name
  varchar_36_ type
  datetime_3_ updatedAt
}
"agent_execution_threads" {
  varchar_16_ accessScope
  varchar_36_ agentId FK
  varchar_255_ agentName
  datetime_3_ createdAt
  varchar_8_ emoji
  varchar_128_ id PK
  boolean isReplay
  boolean isTestChat
  varchar ownerId FK
  varchar_36_ parentAgentId
  varchar_128_ parentThreadId
  varchar_255_ projectId FK
  INTEGER sessionNumber
  varchar_32_ taskId
  TEXT taskStop
  varchar_36_ taskVersionId FK
  boolean testChatHadWorld
  TEXT testChatSimulator
  VARCHAR_32_ testTaskId
  varchar_255_ title
  INTEGER totalCompletionTokens
  REAL totalCost
  INTEGER totalDuration
  INTEGER totalPromptTokens
  datetime_3_ updatedAt
}
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
