# public.mcp_server

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| createdAt | timestamp(3) with time zone | CURRENT_TIMESTAMP(3) | false |  |  |  |
| createdById | uuid |  | true |  | [public.user](public.user.md) | Creator. NULL after the user is deleted |
| deletedAt | timestamp(3) with time zone |  | true |  |  | Soft delete. NULL for a server that is not deleted |
| description | text | ''::text | false |  |  | Clients get it as the MCP instructions |
| draftVersionId | uuid |  | true |  |  | The version that the editor and the preview show. Set for every server after the insert |
| id | uuid |  | false | [public.knowledge_mcp_server_file](public.knowledge_mcp_server_file.md) [public.mcp_server_block](public.mcp_server_block.md) [public.mcp_server_connection](public.mcp_server_connection.md) [public.mcp_server_event](public.mcp_server_event.md) [public.mcp_server_publish_event](public.mcp_server_publish_event.md) [public.mcp_server_reserved_slug](public.mcp_server_reserved_slug.md) [public.mcp_server_tool](public.mcp_server_tool.md) [public.mcp_server_tool_call](public.mcp_server_tool_call.md) [public.mcp_server_version](public.mcp_server_version.md) |  | UUIDv7, made by the application |
| name | varchar(128) |  | false |  |  |  |
| previewAccess | varchar(16) | 'editors'::character varying | false |  |  | Who can use the preview URL: the editors of the server, or all project members |
| projectId | varchar(36) |  | false |  | [public.project](public.project.md) |  |
| publishedVersionId | uuid |  | true |  |  | The version that the server URL serves. NULL when the server is not published |
| slug | varchar(128) |  | false |  |  | Path segment of the server URL. It never changes. A deleted server keeps it, until its project is deleted |
| updatedAt | timestamp(3) with time zone | CURRENT_TIMESTAMP(3) | false |  |  |  |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| CHK_mcp_server_previewAccess | CHECK | CHECK ((("previewAccess")::text = ANY ((ARRAY['editors'::character varying, 'members'::character varying])::text[]))) |
| FK_6f64b29cefbc1d0aa5ae1ecc78c | FOREIGN KEY | FOREIGN KEY ("createdById") REFERENCES "user"(id) ON DELETE SET NULL |
| FK_dd85c7c51f3c8137aecb1cafd34 | FOREIGN KEY | FOREIGN KEY ("projectId") REFERENCES project(id) ON DELETE CASCADE |
| PK_940f98ed91dd060f63e6fc5634e | PRIMARY KEY | PRIMARY KEY (id) |
| mcp_server_createdAt_not_null | n | NOT NULL "createdAt" |
| mcp_server_description_not_null | n | NOT NULL description |
| mcp_server_id_not_null | n | NOT NULL id |
| mcp_server_name_not_null | n | NOT NULL name |
| mcp_server_previewAccess_not_null | n | NOT NULL "previewAccess" |
| mcp_server_projectId_not_null | n | NOT NULL "projectId" |
| mcp_server_slug_not_null | n | NOT NULL slug |
| mcp_server_updatedAt_not_null | n | NOT NULL "updatedAt" |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_6f64b29cefbc1d0aa5ae1ecc78 | CREATE INDEX "IDX_6f64b29cefbc1d0aa5ae1ecc78" ON public.mcp_server USING btree ("createdById") |
| IDX_dd85c7c51f3c8137aecb1cafd3 | CREATE INDEX "IDX_dd85c7c51f3c8137aecb1cafd3" ON public.mcp_server USING btree ("projectId") |
| IDX_mcp_server_draftVersionId | CREATE INDEX "IDX_mcp_server_draftVersionId" ON public.mcp_server USING btree ("draftVersionId") |
| IDX_mcp_server_publishedVersionId | CREATE INDEX "IDX_mcp_server_publishedVersionId" ON public.mcp_server USING btree ("publishedVersionId") |
| PK_940f98ed91dd060f63e6fc5634e | CREATE UNIQUE INDEX "PK_940f98ed91dd060f63e6fc5634e" ON public.mcp_server USING btree (id) |

## Relations

```mermaid
erDiagram

"public.mcp_server" }o--o| "public.user" : "FOREIGN KEY (#quot;createdById#quot;) REFERENCES #quot;user#quot;(id) ON DELETE SET NULL"
"public.knowledge_mcp_server_file" }o--|| "public.mcp_server" : "FOREIGN KEY (#quot;mcpServerId#quot;) REFERENCES mcp_server(id) ON DELETE CASCADE"
"public.mcp_server_block" }o--|| "public.mcp_server" : "FOREIGN KEY (#quot;serverId#quot;) REFERENCES mcp_server(id) ON DELETE CASCADE"
"public.mcp_server_connection" }o--|| "public.mcp_server" : "FOREIGN KEY (#quot;serverId#quot;) REFERENCES mcp_server(id) ON DELETE CASCADE"
"public.mcp_server_event" }o--|| "public.mcp_server" : "FOREIGN KEY (#quot;serverId#quot;) REFERENCES mcp_server(id) ON DELETE CASCADE"
"public.mcp_server_publish_event" }o--|| "public.mcp_server" : "FOREIGN KEY (#quot;serverId#quot;) REFERENCES mcp_server(id) ON DELETE CASCADE"
"public.mcp_server_reserved_slug" }o--|| "public.mcp_server" : "FOREIGN KEY (#quot;serverId#quot;) REFERENCES mcp_server(id) ON DELETE CASCADE"
"public.mcp_server_tool" }o--|| "public.mcp_server" : "FOREIGN KEY (#quot;serverId#quot;) REFERENCES mcp_server(id) ON DELETE CASCADE"
"public.mcp_server_tool_call" }o--|| "public.mcp_server" : "FOREIGN KEY (#quot;serverId#quot;) REFERENCES mcp_server(id) ON DELETE CASCADE"
"public.mcp_server_version" }o--|| "public.mcp_server" : "FOREIGN KEY (#quot;serverId#quot;) REFERENCES mcp_server(id) ON DELETE CASCADE"
"public.mcp_server" }o--|| "public.project" : "FOREIGN KEY (#quot;projectId#quot;) REFERENCES project(id) ON DELETE CASCADE"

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
"public.knowledge_mcp_server_file" {
  timestamp_3__with_time_zone createdAt
  uuid createdById FK
  integer fileSizeBytes
  varchar_16_ id
  uuid mcpServerId FK
  varchar_255_ mimeType
  varchar_255_ name
  varchar_36_ projectId FK
  text storageKey
  varchar_2_ storedAt
  timestamp_3__with_time_zone updatedAt
}
"public.mcp_server_block" {
  timestamp_3__with_time_zone blockedAt
  uuid blockedById FK
  uuid serverId FK
  uuid userId FK
}
"public.mcp_server_connection" {
  varchar_255_ clientName
  timestamp_3__with_time_zone firstUsedAt
  timestamp_3__with_time_zone lastUsedAt
  varchar oauthClientId FK
  uuid serverId FK
  varchar_16_ target
  uuid userId FK
}
"public.mcp_server_event" {
  timestamp_3__with_time_zone createdAt
  json data
  uuid eventTypeId
  varchar_36_ executionId
  bigint id
  varchar_64_ name
  uuid serverId FK
  varchar_36_ workflowId
}
"public.mcp_server_publish_event" {
  timestamp_3__with_time_zone createdAt
  json dependencies
  varchar_32_ event
  integer id
  uuid serverId FK
  uuid userId FK
  uuid versionId FK
}
"public.mcp_server_reserved_slug" {
  timestamp_3__with_time_zone reservedAt
  uuid serverId FK
  varchar_128_ slug
}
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
"public.mcp_server_version" {
  timestamp_3__with_time_zone createdAt
  uuid createdById FK
  text description
  text events
  uuid id
  text labelDescription
  varchar_128_ labelName
  varchar_128_ name
  integer number
  uuid serverId FK
  varchar_128_ slug
}
"public.project" {
  timestamp_3__with_time_zone createdAt
  uuid creatorId FK
  json customTelemetryTags
  varchar_512_ description
  json icon
  varchar_36_ id
  varchar_255_ name
  varchar_36_ type
  timestamp_3__with_time_zone updatedAt
}
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
