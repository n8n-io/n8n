# agent_custom_field_value

## Description

<details>
<summary><strong>Table Definition</strong></summary>

```sql
CREATE TABLE "agent_custom_field_value" ("id" integer PRIMARY KEY NOT NULL, "definitionId" integer NOT NULL, "agentId" varchar(36) NOT NULL, "definitionType" varchar(32) NOT NULL, "optionId" integer, "userId" varchar, CONSTRAINT "CHK_agent_field_value_one_value" CHECK (("definitionType" = 'user' AND "optionId" IS NULL AND "userId" IS NOT NULL) OR ("definitionType" <> 'user' AND "optionId" IS NOT NULL AND "userId" IS NULL)), CONSTRAINT "FK_agent_field_value_definitionId" FOREIGN KEY ("definitionId", "definitionType") REFERENCES "custom_field_definition" ("id", "type") ON DELETE CASCADE, CONSTRAINT "FK_agent_field_value_agentId" FOREIGN KEY ("agentId") REFERENCES "agents" ("id") ON DELETE CASCADE, CONSTRAINT "FK_agent_field_value_optionId" FOREIGN KEY ("optionId", "definitionId") REFERENCES "custom_field_option" ("id", "definitionId") ON DELETE CASCADE, CONSTRAINT "FK_agent_field_value_userId" FOREIGN KEY ("userId") REFERENCES "user" ("id") ON DELETE CASCADE)
```

</details>

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| agentId | varchar(36) |  | false |  | [agents](agents.md) |  |
| definitionId | INTEGER |  | false |  | [custom_field_option](custom_field_option.md) [custom_field_definition](custom_field_definition.md) |  |
| definitionType | varchar(32) |  | false |  | [custom_field_definition](custom_field_definition.md) |  |
| id | INTEGER |  | false |  |  |  |
| optionId | INTEGER |  | true |  | [custom_field_option](custom_field_option.md) |  |
| userId | varchar |  | true |  | [user](user.md) |  |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| - | CHECK | CHECK (("definitionType" = 'user' AND "optionId" IS NULL AND "userId" IS NOT NULL) OR ("definitionType" <> 'user' AND "optionId" IS NOT NULL AND "userId" IS NULL)) |
| - (Foreign key ID: 0) | FOREIGN KEY | FOREIGN KEY (userId) REFERENCES user (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| - (Foreign key ID: 1) | FOREIGN KEY | FOREIGN KEY (optionId, definitionId) REFERENCES custom_field_option (id, definitionId) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| - (Foreign key ID: 2) | FOREIGN KEY | FOREIGN KEY (agentId) REFERENCES agents (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| - (Foreign key ID: 3) | FOREIGN KEY | FOREIGN KEY (definitionId, definitionType) REFERENCES custom_field_definition (id, type) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| id | PRIMARY KEY | PRIMARY KEY (id) |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_agent_field_value_agentId | CREATE INDEX "IDX_agent_field_value_agentId" ON "agent_custom_field_value" ("agentId")  |
| IDX_agent_field_value_def_option_resource | CREATE UNIQUE INDEX "IDX_agent_field_value_def_option_resource" ON "agent_custom_field_value" ("definitionId", "optionId", "agentId") WHERE "optionId" IS NOT NULL |
| IDX_agent_field_value_definitionId | CREATE INDEX "IDX_agent_field_value_definitionId" ON "agent_custom_field_value" ("definitionId")  |
| IDX_agent_field_value_optionId | CREATE INDEX "IDX_agent_field_value_optionId" ON "agent_custom_field_value" ("optionId")  |
| IDX_agent_field_value_single_value_resource | CREATE UNIQUE INDEX "IDX_agent_field_value_single_value_resource" ON "agent_custom_field_value" ("definitionId", "agentId") WHERE "definitionType" <> 'multi-select' |
| IDX_agent_field_value_userId | CREATE INDEX "IDX_agent_field_value_userId" ON "agent_custom_field_value" ("userId")  |

## Relations

```mermaid
erDiagram

"agent_custom_field_value" }o--|| "agents" : "FOREIGN KEY (agentId) REFERENCES agents (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"agent_custom_field_value" }o--|| "custom_field_option" : "FOREIGN KEY (optionId, definitionId) REFERENCES custom_field_option (id, definitionId) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"agent_custom_field_value" }o--|| "custom_field_definition" : "FOREIGN KEY (definitionId, definitionType) REFERENCES custom_field_definition (id, type) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"agent_custom_field_value" }o--o| "user" : "FOREIGN KEY (userId) REFERENCES user (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"

"agent_custom_field_value" {
  varchar_36_ agentId FK
  INTEGER definitionId FK
  varchar_32_ definitionType FK
  INTEGER id
  INTEGER optionId FK
  varchar userId FK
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
"custom_field_option" {
  INTEGER definitionId FK
  INTEGER id
  varchar_128_ label
  varchar_128_ labelKey
  INTEGER position
}
"custom_field_definition" {
  TEXT appliesTo
  datetime_3_ createdAt
  INTEGER id
  varchar_64_ key
  varchar_128_ label
  boolean required
  varchar_32_ type
  datetime_3_ updatedAt
}
"user" {
  VARCHAR_36_ analyticsUserId
  TEXT avatar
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
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
