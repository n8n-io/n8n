# agent_custom_field_value

## Description

<details>
<summary><strong>Table Definition</strong></summary>

```sql
CREATE TABLE "agent_custom_field_value" ("id" varchar(36) PRIMARY KEY NOT NULL, "definitionId" varchar(36) NOT NULL, "agentId" varchar(36) NOT NULL, "optionId" varchar(36), "userId" varchar, "singleValueKey" varchar(36), CONSTRAINT "CHK_agent_field_value_one_value" CHECK (("optionId" IS NOT NULL AND "userId" IS NULL) OR ("optionId" IS NULL AND "userId" IS NOT NULL)), CONSTRAINT "CHK_agent_field_value_single_value_key" CHECK (("singleValueKey" IS NULL OR "singleValueKey" = "definitionId") AND ("userId" IS NULL OR "singleValueKey" IS NOT NULL)), CONSTRAINT "FK_agent_field_value_definitionId" FOREIGN KEY ("definitionId") REFERENCES "custom_field_definition" ("id") ON DELETE CASCADE, CONSTRAINT "FK_agent_field_value_agentId" FOREIGN KEY ("agentId") REFERENCES "agents" ("id") ON DELETE CASCADE, CONSTRAINT "FK_agent_field_value_optionId" FOREIGN KEY ("optionId") REFERENCES "custom_field_option" ("id") ON DELETE CASCADE, CONSTRAINT "FK_agent_field_value_userId" FOREIGN KEY ("userId") REFERENCES "user" ("id") ON DELETE CASCADE)
```

</details>

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| agentId | varchar(36) |  | false |  | [agents](agents.md) |  |
| definitionId | varchar(36) |  | false |  | [custom_field_definition](custom_field_definition.md) |  |
| id | varchar(36) |  | false |  |  |  |
| optionId | varchar(36) |  | true |  | [custom_field_option](custom_field_option.md) |  |
| singleValueKey | varchar(36) |  | true |  |  |  |
| userId | varchar |  | true |  | [user](user.md) |  |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| - | CHECK | CHECK (("optionId" IS NOT NULL AND "userId" IS NULL) OR ("optionId" IS NULL AND "userId" IS NOT NULL)) |
| - | CHECK | CHECK (("singleValueKey" IS NULL OR "singleValueKey" = "definitionId") AND ("userId" IS NULL OR "singleValueKey" IS NOT NULL)) |
| - (Foreign key ID: 0) | FOREIGN KEY | FOREIGN KEY (userId) REFERENCES user (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| - (Foreign key ID: 1) | FOREIGN KEY | FOREIGN KEY (optionId) REFERENCES custom_field_option (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| - (Foreign key ID: 2) | FOREIGN KEY | FOREIGN KEY (agentId) REFERENCES agents (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| - (Foreign key ID: 3) | FOREIGN KEY | FOREIGN KEY (definitionId) REFERENCES custom_field_definition (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| id | PRIMARY KEY | PRIMARY KEY (id) |
| sqlite_autoindex_agent_custom_field_value_1 | PRIMARY KEY | PRIMARY KEY (id) |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_agent_field_value_agentId | CREATE INDEX "IDX_agent_field_value_agentId" ON "agent_custom_field_value" ("agentId")  |
| IDX_agent_field_value_def_option_resource | CREATE UNIQUE INDEX "IDX_agent_field_value_def_option_resource" ON "agent_custom_field_value" ("definitionId", "optionId", "agentId")  |
| IDX_agent_field_value_def_user_resource | CREATE UNIQUE INDEX "IDX_agent_field_value_def_user_resource" ON "agent_custom_field_value" ("definitionId", "userId", "agentId")  |
| IDX_agent_field_value_optionId | CREATE INDEX "IDX_agent_field_value_optionId" ON "agent_custom_field_value" ("optionId")  |
| IDX_agent_field_value_single_value_resource | CREATE UNIQUE INDEX "IDX_agent_field_value_single_value_resource" ON "agent_custom_field_value" ("singleValueKey", "agentId")  |
| IDX_agent_field_value_userId | CREATE INDEX "IDX_agent_field_value_userId" ON "agent_custom_field_value" ("userId")  |
| sqlite_autoindex_agent_custom_field_value_1 | PRIMARY KEY (id) |

## Relations

```mermaid
erDiagram

"agent_custom_field_value" }o--|| "agents" : "FOREIGN KEY (agentId) REFERENCES agents (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"agent_custom_field_value" }o--|| "custom_field_definition" : "FOREIGN KEY (definitionId) REFERENCES custom_field_definition (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"agent_custom_field_value" }o--o| "custom_field_option" : "FOREIGN KEY (optionId) REFERENCES custom_field_option (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"agent_custom_field_value" }o--o| "user" : "FOREIGN KEY (userId) REFERENCES user (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"

"agent_custom_field_value" {
  varchar_36_ agentId FK
  varchar_36_ definitionId FK
  varchar_36_ id PK
  varchar_36_ optionId FK
  varchar_36_ singleValueKey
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
  TEXT schema
  varchar_16_ scope
  datetime_3_ setupCompletedAt
  TEXT skills
  TEXT tools
  datetime_3_ updatedAt
  varchar_36_ versionId
}
"custom_field_definition" {
  TEXT appliesTo
  datetime_3_ createdAt
  varchar_36_ id PK
  varchar_64_ key
  varchar_128_ label
  boolean required
  varchar_32_ type
  datetime_3_ updatedAt
}
"custom_field_option" {
  varchar_36_ definitionId FK
  varchar_36_ id PK
  varchar_128_ label
  varchar_128_ labelKey
  INTEGER position
}
"user" {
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
