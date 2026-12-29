# public.workflow_custom_field_value

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| definitionId | integer |  | false |  | [public.custom_field_definition](public.custom_field_definition.md) [public.custom_field_option](public.custom_field_option.md) |  |
| definitionType | varchar(32) |  | false |  | [public.custom_field_definition](public.custom_field_definition.md) | Must match the type of the definition |
| id | integer |  | false |  |  |  |
| optionId | integer |  | true |  | [public.custom_field_option](public.custom_field_option.md) | The option of a single-select or multi-select value, else NULL |
| userId | uuid |  | true |  | [public.user](public.user.md) | The user of a user value, else NULL |
| workflowId | varchar(36) |  | false |  | [public.workflow_entity](public.workflow_entity.md) |  |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| CHK_wf_field_value_one_value | CHECK | CHECK ((((("definitionType")::text = 'user'::text) AND ("optionId" IS NULL) AND ("userId" IS NOT NULL)) OR ((("definitionType")::text <> 'user'::text) AND ("optionId" IS NOT NULL) AND ("userId" IS NULL)))) |
| FK_wf_field_value_definitionId | FOREIGN KEY | FOREIGN KEY ("definitionId", "definitionType") REFERENCES custom_field_definition(id, type) ON DELETE CASCADE |
| FK_wf_field_value_optionId | FOREIGN KEY | FOREIGN KEY ("optionId", "definitionId") REFERENCES custom_field_option(id, "definitionId") ON DELETE CASCADE |
| FK_wf_field_value_userId | FOREIGN KEY | FOREIGN KEY ("userId") REFERENCES "user"(id) ON DELETE CASCADE |
| FK_wf_field_value_workflowId | FOREIGN KEY | FOREIGN KEY ("workflowId") REFERENCES workflow_entity(id) ON DELETE CASCADE |
| PK_c3e132420100fb1ad07e55bef5e | PRIMARY KEY | PRIMARY KEY (id) |
| workflow_custom_field_value_definitionId_not_null | n | NOT NULL "definitionId" |
| workflow_custom_field_value_definitionType_not_null | n | NOT NULL "definitionType" |
| workflow_custom_field_value_id_not_null | n | NOT NULL id |
| workflow_custom_field_value_workflowId_not_null | n | NOT NULL "workflowId" |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_wf_field_value_def_option_resource | CREATE UNIQUE INDEX "IDX_wf_field_value_def_option_resource" ON public.workflow_custom_field_value USING btree ("definitionId", "optionId", "workflowId") WHERE ("optionId" IS NOT NULL) |
| IDX_wf_field_value_definitionId | CREATE INDEX "IDX_wf_field_value_definitionId" ON public.workflow_custom_field_value USING btree ("definitionId") |
| IDX_wf_field_value_optionId | CREATE INDEX "IDX_wf_field_value_optionId" ON public.workflow_custom_field_value USING btree ("optionId") |
| IDX_wf_field_value_single_value_resource | CREATE UNIQUE INDEX "IDX_wf_field_value_single_value_resource" ON public.workflow_custom_field_value USING btree ("definitionId", "workflowId") WHERE (("definitionType")::text <> 'multi-select'::text) |
| IDX_wf_field_value_userId | CREATE INDEX "IDX_wf_field_value_userId" ON public.workflow_custom_field_value USING btree ("userId") |
| IDX_wf_field_value_workflowId | CREATE INDEX "IDX_wf_field_value_workflowId" ON public.workflow_custom_field_value USING btree ("workflowId") |
| PK_c3e132420100fb1ad07e55bef5e | CREATE UNIQUE INDEX "PK_c3e132420100fb1ad07e55bef5e" ON public.workflow_custom_field_value USING btree (id) |

## Relations

```mermaid
erDiagram

"public.workflow_custom_field_value" }o--|| "public.custom_field_definition" : "FOREIGN KEY (#quot;definitionId#quot;, #quot;definitionType#quot;) REFERENCES custom_field_definition(id, type) ON DELETE CASCADE"
"public.workflow_custom_field_value" }o--|| "public.custom_field_option" : "FOREIGN KEY (#quot;optionId#quot;, #quot;definitionId#quot;) REFERENCES custom_field_option(id, #quot;definitionId#quot;) ON DELETE CASCADE"
"public.workflow_custom_field_value" }o--o| "public.user" : "FOREIGN KEY (#quot;userId#quot;) REFERENCES #quot;user#quot;(id) ON DELETE CASCADE"
"public.workflow_custom_field_value" }o--|| "public.workflow_entity" : "FOREIGN KEY (#quot;workflowId#quot;) REFERENCES workflow_entity(id) ON DELETE CASCADE"

"public.workflow_custom_field_value" {
  integer definitionId FK
  varchar_32_ definitionType FK
  integer id
  integer optionId FK
  uuid userId FK
  varchar_36_ workflowId FK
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
"public.workflow_entity" {
  boolean active
  varchar_36_ activeVersionId FK
  json connections
  timestamp_3__with_time_zone createdAt
  text description
  varchar_36_ id
  boolean isArchived
  json meta
  varchar_128_ name
  json nodeGroups
  json nodes
  varchar_36_ parentFolderId FK
  json pinData
  json settings
  varchar sourceWorkflowId
  json staticData
  integer triggerCount
  timestamp_3__with_time_zone updatedAt
  integer versionCounter
  character_36_ versionId
}
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
