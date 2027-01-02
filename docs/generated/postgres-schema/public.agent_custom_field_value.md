# public.agent_custom_field_value

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| agentId | varchar(36) |  | false |  | [public.agents](public.agents.md) |  |
| definitionId | integer |  | false |  | [public.custom_field_definition](public.custom_field_definition.md) [public.custom_field_option](public.custom_field_option.md) |  |
| definitionType | varchar(32) |  | false |  | [public.custom_field_definition](public.custom_field_definition.md) | Must match the type of the definition |
| id | integer |  | false |  |  |  |
| optionId | integer |  | true |  | [public.custom_field_option](public.custom_field_option.md) | The option of a single-select or multi-select value, else NULL |
| userId | uuid |  | true |  | [public.user](public.user.md) | The user of a user value, else NULL |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| CHK_agent_field_value_one_value | CHECK | CHECK ((((("definitionType")::text = 'user'::text) AND ("optionId" IS NULL) AND ("userId" IS NOT NULL)) OR ((("definitionType")::text <> 'user'::text) AND ("optionId" IS NOT NULL) AND ("userId" IS NULL)))) |
| FK_agent_field_value_agentId | FOREIGN KEY | FOREIGN KEY ("agentId") REFERENCES agents(id) ON DELETE CASCADE |
| FK_agent_field_value_definitionId | FOREIGN KEY | FOREIGN KEY ("definitionId", "definitionType") REFERENCES custom_field_definition(id, type) ON DELETE CASCADE |
| FK_agent_field_value_optionId | FOREIGN KEY | FOREIGN KEY ("optionId", "definitionId") REFERENCES custom_field_option(id, "definitionId") ON DELETE CASCADE |
| FK_agent_field_value_userId | FOREIGN KEY | FOREIGN KEY ("userId") REFERENCES "user"(id) ON DELETE CASCADE |
| PK_7158b4052ccd7f08ccfe1131470 | PRIMARY KEY | PRIMARY KEY (id) |
| agent_custom_field_value_agentId_not_null | n | NOT NULL "agentId" |
| agent_custom_field_value_definitionId_not_null | n | NOT NULL "definitionId" |
| agent_custom_field_value_definitionType_not_null | n | NOT NULL "definitionType" |
| agent_custom_field_value_id_not_null | n | NOT NULL id |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_agent_field_value_agentId | CREATE INDEX "IDX_agent_field_value_agentId" ON public.agent_custom_field_value USING btree ("agentId") |
| IDX_agent_field_value_def_option_resource | CREATE UNIQUE INDEX "IDX_agent_field_value_def_option_resource" ON public.agent_custom_field_value USING btree ("definitionId", "optionId", "agentId") WHERE ("optionId" IS NOT NULL) |
| IDX_agent_field_value_definitionId | CREATE INDEX "IDX_agent_field_value_definitionId" ON public.agent_custom_field_value USING btree ("definitionId") |
| IDX_agent_field_value_optionId | CREATE INDEX "IDX_agent_field_value_optionId" ON public.agent_custom_field_value USING btree ("optionId") |
| IDX_agent_field_value_single_value_resource | CREATE UNIQUE INDEX "IDX_agent_field_value_single_value_resource" ON public.agent_custom_field_value USING btree ("definitionId", "agentId") WHERE (("definitionType")::text <> 'multi-select'::text) |
| IDX_agent_field_value_userId | CREATE INDEX "IDX_agent_field_value_userId" ON public.agent_custom_field_value USING btree ("userId") |
| PK_7158b4052ccd7f08ccfe1131470 | CREATE UNIQUE INDEX "PK_7158b4052ccd7f08ccfe1131470" ON public.agent_custom_field_value USING btree (id) |

## Relations

```mermaid
erDiagram

"public.agent_custom_field_value" }o--|| "public.agents" : "FOREIGN KEY (#quot;agentId#quot;) REFERENCES agents(id) ON DELETE CASCADE"
"public.agent_custom_field_value" }o--|| "public.custom_field_definition" : "FOREIGN KEY (#quot;definitionId#quot;, #quot;definitionType#quot;) REFERENCES custom_field_definition(id, type) ON DELETE CASCADE"
"public.agent_custom_field_value" }o--|| "public.custom_field_option" : "FOREIGN KEY (#quot;optionId#quot;, #quot;definitionId#quot;) REFERENCES custom_field_option(id, #quot;definitionId#quot;) ON DELETE CASCADE"
"public.agent_custom_field_value" }o--o| "public.user" : "FOREIGN KEY (#quot;userId#quot;) REFERENCES #quot;user#quot;(id) ON DELETE CASCADE"

"public.agent_custom_field_value" {
  varchar_36_ agentId FK
  integer definitionId FK
  varchar_32_ definitionType FK
  integer id
  integer optionId FK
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
  integer runtimeRevision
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
  integer id
  varchar_64_ key
  varchar_128_ label
  boolean required
  varchar_32_ type
  timestamp_3__with_time_zone updatedAt
}
"public.custom_field_option" {
  integer definitionId FK
  integer id
  varchar_128_ label
  varchar_128_ labelKey
  integer position
}
"public.user" {
  uuid analyticsUserId
  json avatar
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
