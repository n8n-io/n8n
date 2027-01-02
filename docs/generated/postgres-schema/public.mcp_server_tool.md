# public.mcp_server_tool

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| createdAt | timestamp(3) with time zone | CURRENT_TIMESTAMP(3) | false |  |  |  |
| description | text | ''::text | false |  |  |  |
| draftSource | varchar(16) | 'defaults'::character varying | false |  |  | Who wrote the tool text: an AI draft, the defaults of the target, or the builder |
| id | uuid |  | false | [public.mcp_server_tool_call](public.mcp_server_tool_call.md) |  | UUIDv7, made by the application |
| key | uuid |  | false |  |  | Stays the same across versions, so a changed tool is not a removed and an added one |
| kind | varchar(16) |  | false |  |  | What the tool runs: a workflow, a node, an agent, or a skill |
| position | integer | 0 | false |  |  | Order of the tool in the server |
| serverId | uuid |  | false |  | [public.mcp_server](public.mcp_server.md) |  |
| targetId | varchar(36) |  | true |  |  | ID of the workflow, agent, or skill. NULL for a node tool |
| toolData | json |  | true |  |  | Fixed input values of a workflow tool, or the node definition of a node tool. NULL when the tool has none |
| toolName | varchar(64) |  | false |  |  | Name that clients see. Unique in the server |
| updatedAt | timestamp(3) with time zone | CURRENT_TIMESTAMP(3) | false |  |  |  |
| versionId | uuid |  | false |  | [public.mcp_server_version](public.mcp_server_version.md) | The version that holds this tool row |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| CHK_mcp_server_tool_draftSource | CHECK | CHECK ((("draftSource")::text = ANY ((ARRAY['ai'::character varying, 'defaults'::character varying, 'edited'::character varying])::text[]))) |
| CHK_mcp_server_tool_kind | CHECK | CHECK (((kind)::text = ANY ((ARRAY['workflow'::character varying, 'node'::character varying, 'agent'::character varying, 'skill'::character varying])::text[]))) |
| FK_10908eb6a9a6b5191ec5099ab40 | FOREIGN KEY | FOREIGN KEY ("versionId") REFERENCES mcp_server_version(id) ON DELETE CASCADE |
| FK_7b01d158967aa247f8d3b3b89dd | FOREIGN KEY | FOREIGN KEY ("serverId") REFERENCES mcp_server(id) ON DELETE CASCADE |
| PK_2b0bacf1aff9c11c7e7a1fdf0e0 | PRIMARY KEY | PRIMARY KEY (id) |
| mcp_server_tool_createdAt_not_null | n | NOT NULL "createdAt" |
| mcp_server_tool_description_not_null | n | NOT NULL description |
| mcp_server_tool_draftSource_not_null | n | NOT NULL "draftSource" |
| mcp_server_tool_id_not_null | n | NOT NULL id |
| mcp_server_tool_key_not_null | n | NOT NULL key |
| mcp_server_tool_kind_not_null | n | NOT NULL kind |
| mcp_server_tool_position_not_null | n | NOT NULL "position" |
| mcp_server_tool_serverId_not_null | n | NOT NULL "serverId" |
| mcp_server_tool_toolName_not_null | n | NOT NULL "toolName" |
| mcp_server_tool_updatedAt_not_null | n | NOT NULL "updatedAt" |
| mcp_server_tool_versionId_not_null | n | NOT NULL "versionId" |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_mcp_server_tool_kind_targetId | CREATE INDEX "IDX_mcp_server_tool_kind_targetId" ON public.mcp_server_tool USING btree (kind, "targetId") |
| IDX_mcp_server_tool_serverId | CREATE INDEX "IDX_mcp_server_tool_serverId" ON public.mcp_server_tool USING btree ("serverId") |
| IDX_mcp_server_tool_versionId_toolName | CREATE UNIQUE INDEX "IDX_mcp_server_tool_versionId_toolName" ON public.mcp_server_tool USING btree ("versionId", "toolName") |
| PK_2b0bacf1aff9c11c7e7a1fdf0e0 | CREATE UNIQUE INDEX "PK_2b0bacf1aff9c11c7e7a1fdf0e0" ON public.mcp_server_tool USING btree (id) |

## Relations

```mermaid
erDiagram

"public.mcp_server_tool_call" }o--o| "public.mcp_server_tool" : "FOREIGN KEY (#quot;toolId#quot;) REFERENCES mcp_server_tool(id) ON DELETE SET NULL"
"public.mcp_server_tool" }o--|| "public.mcp_server" : "FOREIGN KEY (#quot;serverId#quot;) REFERENCES mcp_server(id) ON DELETE CASCADE"
"public.mcp_server_tool" }o--|| "public.mcp_server_version" : "FOREIGN KEY (#quot;versionId#quot;) REFERENCES mcp_server_version(id) ON DELETE CASCADE"

"public.mcp_server_tool" {
  timestamp_3__with_time_zone createdAt
  text description
  varchar_16_ draftSource
  uuid id
  uuid key
  varchar_16_ kind
  integer position
  uuid serverId FK
  varchar_36_ targetId
  json toolData
  varchar_64_ toolName
  timestamp_3__with_time_zone updatedAt
  uuid versionId FK
}
"public.mcp_server_tool_call" {
  varchar_255_ clientName
  integer durationMs
  text errorMessage
  varchar_36_ executionId
  integer id
  boolean isPreview
  varchar oauthClientId FK
  uuid serverId FK
  timestamp_3__with_time_zone startedAt
  varchar_16_ status
  varchar_36_ targetId
  uuid toolId FK
  varchar_16_ toolKind
  varchar_64_ toolName
  uuid userId FK
  uuid versionId FK
}
"public.mcp_server" {
  timestamp_3__with_time_zone createdAt
  uuid createdById FK
  timestamp_3__with_time_zone deletedAt
  text description
  uuid draftVersionId
  uuid id
  varchar_128_ name
  varchar_16_ previewAccess
  varchar_36_ projectId FK
  uuid publishedVersionId
  varchar_128_ slug
  timestamp_3__with_time_zone updatedAt
}
"public.mcp_server_version" {
  timestamp_3__with_time_zone createdAt
  uuid createdById FK
  text description
  uuid id
  text labelDescription
  varchar_128_ labelName
  varchar_128_ name
  integer number
  uuid serverId FK
  varchar_128_ slug
}
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
