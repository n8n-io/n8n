# public.agent_custom_field_value

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| agentId | varchar(36) |  | false |  | [public.agents](public.agents.md) |  |
| definitionId | varchar(36) |  | false |  | [public.custom_field_definition](public.custom_field_definition.md) |  |
| id | varchar(36) |  | false |  |  |  |
| optionId | varchar(36) |  | true |  | [public.custom_field_option](public.custom_field_option.md) | The option of a single-select or multi-select value, else NULL |
| singleValueKey | varchar(36) |  | true |  |  | The definition id for a single-select or user value, NULL for a multi-select value |
| userId | uuid |  | true |  | [public.user](public.user.md) | The user of a user value, else NULL |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| CHK_agent_field_value_one_value | CHECK | CHECK (((("optionId" IS NOT NULL) AND ("userId" IS NULL)) OR (("optionId" IS NULL) AND ("userId" IS NOT NULL)))) |
| CHK_agent_field_value_single_value_key | CHECK | CHECK (((("singleValueKey" IS NULL) OR (("singleValueKey")::text = ("definitionId")::text)) AND (("userId" IS NULL) OR ("singleValueKey" IS NOT NULL)))) |
| FK_agent_field_value_agentId | FOREIGN KEY | FOREIGN KEY ("agentId") REFERENCES agents(id) ON DELETE CASCADE |
| FK_agent_field_value_definitionId | FOREIGN KEY | FOREIGN KEY ("definitionId") REFERENCES custom_field_definition(id) ON DELETE CASCADE |
| FK_agent_field_value_optionId | FOREIGN KEY | FOREIGN KEY ("optionId") REFERENCES custom_field_option(id) ON DELETE CASCADE |
| FK_agent_field_value_userId | FOREIGN KEY | FOREIGN KEY ("userId") REFERENCES "user"(id) ON DELETE CASCADE |
| PK_7158b4052ccd7f08ccfe1131470 | PRIMARY KEY | PRIMARY KEY (id) |
| agent_custom_field_value_agentId_not_null | n | NOT NULL "agentId" |
| agent_custom_field_value_definitionId_not_null | n | NOT NULL "definitionId" |
| agent_custom_field_value_id_not_null | n | NOT NULL id |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_agent_field_value_agentId | CREATE INDEX "IDX_agent_field_value_agentId" ON public.agent_custom_field_value USING btree ("agentId") |
| IDX_agent_field_value_def_option_resource | CREATE UNIQUE INDEX "IDX_agent_field_value_def_option_resource" ON public.agent_custom_field_value USING btree ("definitionId", "optionId", "agentId") |
| IDX_agent_field_value_def_user_resource | CREATE UNIQUE INDEX "IDX_agent_field_value_def_user_resource" ON public.agent_custom_field_value USING btree ("definitionId", "userId", "agentId") |
| IDX_agent_field_value_optionId | CREATE INDEX "IDX_agent_field_value_optionId" ON public.agent_custom_field_value USING btree ("optionId") |
| IDX_agent_field_value_single_value_resource | CREATE UNIQUE INDEX "IDX_agent_field_value_single_value_resource" ON public.agent_custom_field_value USING btree ("singleValueKey", "agentId") |
| IDX_agent_field_value_userId | CREATE INDEX "IDX_agent_field_value_userId" ON public.agent_custom_field_value USING btree ("userId") |
| PK_7158b4052ccd7f08ccfe1131470 | CREATE UNIQUE INDEX "PK_7158b4052ccd7f08ccfe1131470" ON public.agent_custom_field_value USING btree (id) |

## Relations

```mermaid
erDiagram

"public.agent_custom_field_value" }o--|| "public.agents" : "FOREIGN KEY (#quot;agentId#quot;) REFERENCES agents(id) ON DELETE CASCADE"
"public.agent_custom_field_value" }o--|| "public.custom_field_definition" : "FOREIGN KEY (#quot;definitionId#quot;) REFERENCES custom_field_definition(id) ON DELETE CASCADE"
"public.agent_custom_field_value" }o--o| "public.custom_field_option" : "FOREIGN KEY (#quot;optionId#quot;) REFERENCES custom_field_option(id) ON DELETE CASCADE"
"public.agent_custom_field_value" }o--o| "public.user" : "FOREIGN KEY (#quot;userId#quot;) REFERENCES #quot;user#quot;(id) ON DELETE CASCADE"

"public.agent_custom_field_value" {
  varchar_36_ agentId FK
  varchar_36_ definitionId FK
  varchar_36_ id
  varchar_36_ optionId FK
  varchar_36_ singleValueKey
  uuid userId FK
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
  json schema
  varchar_16_ scope
  timestamp_3__with_time_zone setupCompletedAt
  json skills
  json tools
  timestamp_3__with_time_zone updatedAt
  varchar_36_ versionId
}
"public.custom_field_definition" {
  json appliesTo
  timestamp_3__with_time_zone createdAt
  varchar_36_ id
  varchar_64_ key
  varchar_128_ label
  boolean required
  varchar_32_ type
  timestamp_3__with_time_zone updatedAt
}
"public.custom_field_option" {
  varchar_36_ definitionId FK
  varchar_36_ id
  varchar_128_ label
  varchar_128_ labelKey
  integer position
}
"public.user" {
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
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
