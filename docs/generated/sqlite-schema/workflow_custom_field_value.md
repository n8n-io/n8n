# workflow_custom_field_value

## Description

<details>
<summary><strong>Table Definition</strong></summary>

```sql
CREATE TABLE "workflow_custom_field_value" ("id" integer PRIMARY KEY NOT NULL, "definitionId" integer NOT NULL, "workflowId" varchar(36) NOT NULL, "definitionType" varchar(32) NOT NULL, "optionId" integer, "userId" varchar, CONSTRAINT "CHK_wf_field_value_one_value" CHECK (("definitionType" = 'user' AND "optionId" IS NULL AND "userId" IS NOT NULL) OR ("definitionType" <> 'user' AND "optionId" IS NOT NULL AND "userId" IS NULL)), CONSTRAINT "FK_wf_field_value_definitionId" FOREIGN KEY ("definitionId", "definitionType") REFERENCES "custom_field_definition" ("id", "type") ON DELETE CASCADE, CONSTRAINT "FK_wf_field_value_workflowId" FOREIGN KEY ("workflowId") REFERENCES "workflow_entity" ("id") ON DELETE CASCADE, CONSTRAINT "FK_wf_field_value_optionId" FOREIGN KEY ("optionId", "definitionId") REFERENCES "custom_field_option" ("id", "definitionId") ON DELETE CASCADE, CONSTRAINT "FK_wf_field_value_userId" FOREIGN KEY ("userId") REFERENCES "user" ("id") ON DELETE CASCADE)
```

</details>

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| definitionId | INTEGER |  | false |  | [custom_field_option](custom_field_option.md) [custom_field_definition](custom_field_definition.md) |  |
| definitionType | varchar(32) |  | false |  | [custom_field_definition](custom_field_definition.md) |  |
| id | INTEGER |  | false |  |  |  |
| optionId | INTEGER |  | true |  | [custom_field_option](custom_field_option.md) |  |
| userId | varchar |  | true |  | [user](user.md) |  |
| workflowId | varchar(36) |  | false |  | [workflow_entity](workflow_entity.md) |  |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| - | CHECK | CHECK (("definitionType" = 'user' AND "optionId" IS NULL AND "userId" IS NOT NULL) OR ("definitionType" <> 'user' AND "optionId" IS NOT NULL AND "userId" IS NULL)) |
| - (Foreign key ID: 0) | FOREIGN KEY | FOREIGN KEY (userId) REFERENCES user (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| - (Foreign key ID: 1) | FOREIGN KEY | FOREIGN KEY (optionId, definitionId) REFERENCES custom_field_option (id, definitionId) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| - (Foreign key ID: 2) | FOREIGN KEY | FOREIGN KEY (workflowId) REFERENCES workflow_entity (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| - (Foreign key ID: 3) | FOREIGN KEY | FOREIGN KEY (definitionId, definitionType) REFERENCES custom_field_definition (id, type) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| id | PRIMARY KEY | PRIMARY KEY (id) |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_wf_field_value_def_option_resource | CREATE UNIQUE INDEX "IDX_wf_field_value_def_option_resource" ON "workflow_custom_field_value" ("definitionId", "optionId", "workflowId") WHERE "optionId" IS NOT NULL |
| IDX_wf_field_value_definitionId | CREATE INDEX "IDX_wf_field_value_definitionId" ON "workflow_custom_field_value" ("definitionId")  |
| IDX_wf_field_value_optionId | CREATE INDEX "IDX_wf_field_value_optionId" ON "workflow_custom_field_value" ("optionId")  |
| IDX_wf_field_value_single_value_resource | CREATE UNIQUE INDEX "IDX_wf_field_value_single_value_resource" ON "workflow_custom_field_value" ("definitionId", "workflowId") WHERE "definitionType" <> 'multi-select' |
| IDX_wf_field_value_userId | CREATE INDEX "IDX_wf_field_value_userId" ON "workflow_custom_field_value" ("userId")  |
| IDX_wf_field_value_workflowId | CREATE INDEX "IDX_wf_field_value_workflowId" ON "workflow_custom_field_value" ("workflowId")  |

## Relations

```mermaid
erDiagram

"workflow_custom_field_value" }o--|| "custom_field_option" : "FOREIGN KEY (optionId, definitionId) REFERENCES custom_field_option (id, definitionId) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"workflow_custom_field_value" }o--|| "custom_field_definition" : "FOREIGN KEY (definitionId, definitionType) REFERENCES custom_field_definition (id, type) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"workflow_custom_field_value" }o--o| "user" : "FOREIGN KEY (userId) REFERENCES user (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"workflow_custom_field_value" }o--|| "workflow_entity" : "FOREIGN KEY (workflowId) REFERENCES workflow_entity (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"

"workflow_custom_field_value" {
  INTEGER definitionId FK
  varchar_32_ definitionType FK
  INTEGER id
  INTEGER optionId FK
  varchar userId FK
  varchar_36_ workflowId FK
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
"workflow_entity" {
  boolean active
  varchar_36_ activeVersionId FK
  TEXT connections
  datetime_3_ createdAt
  TEXT description
  varchar_36_ id PK
  boolean isArchived
  TEXT meta
  varchar_128_ name
  TEXT nodeGroups
  TEXT nodes
  varchar_36_ parentFolderId FK
  TEXT pinData
  TEXT settings
  varchar sourceWorkflowId
  TEXT staticData
  INTEGER triggerCount
  datetime_3_ updatedAt
  INTEGER versionCounter
  varchar_36_ versionId
}
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
