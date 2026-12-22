# public.mcp_server_version

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| apps | json |  | true |  |  |  |
| createdAt | timestamp(3) with time zone | CURRENT_TIMESTAMP(3) | false |  |  |  |
| createdById | uuid |  | true |  | [public.user](public.user.md) | Who saved the version. NULL after the user is deleted |
| description | text | ''::text | false |  |  | Clients get it as the MCP instructions |
| id | uuid |  | false | [public.mcp_server_publish_event](public.mcp_server_publish_event.md) [public.mcp_server_tool](public.mcp_server_tool.md) [public.mcp_server_tool_call](public.mcp_server_tool_call.md) |  | UUIDv7, made by the application. Clients send it back to detect a stale save |
| labelDescription | text |  | true |  |  | Description from the publish dialog or from "Name version". NULL without one |
| labelName | varchar(128) |  | true |  |  | Name from the publish dialog or from "Name version". NULL without a name |
| name | varchar(128) |  | false |  |  |  |
| number | integer |  | true |  |  | 1, 2, 3 for a published version. NULL for a saved version that was never published |
| serverId | uuid |  | false |  | [public.mcp_server](public.mcp_server.md) |  |
| slug | varchar(128) |  | false |  |  | Path segment of the server URL |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| FK_5966b3294bda8c8ae7aaba6934e | FOREIGN KEY | FOREIGN KEY ("createdById") REFERENCES "user"(id) ON DELETE SET NULL |
| FK_f63f440a3a0f6a0dac1ee254a56 | FOREIGN KEY | FOREIGN KEY ("serverId") REFERENCES mcp_server(id) ON DELETE CASCADE |
| PK_1c0f5c90363b1e82f36d739de6b | PRIMARY KEY | PRIMARY KEY (id) |
| mcp_server_version_createdAt_not_null | n | NOT NULL "createdAt" |
| mcp_server_version_description_not_null | n | NOT NULL description |
| mcp_server_version_id_not_null | n | NOT NULL id |
| mcp_server_version_name_not_null | n | NOT NULL name |
| mcp_server_version_serverId_not_null | n | NOT NULL "serverId" |
| mcp_server_version_slug_not_null | n | NOT NULL slug |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_1c98086264259fb263eb83fe87 | CREATE UNIQUE INDEX "IDX_1c98086264259fb263eb83fe87" ON public.mcp_server_version USING btree ("serverId", number) |
| IDX_5966b3294bda8c8ae7aaba6934 | CREATE INDEX "IDX_5966b3294bda8c8ae7aaba6934" ON public.mcp_server_version USING btree ("createdById") |
| IDX_bb1359069b0277442d354a5817 | CREATE INDEX "IDX_bb1359069b0277442d354a5817" ON public.mcp_server_version USING btree (slug) |
| PK_1c0f5c90363b1e82f36d739de6b | CREATE UNIQUE INDEX "PK_1c0f5c90363b1e82f36d739de6b" ON public.mcp_server_version USING btree (id) |

## Relations

```mermaid
erDiagram

"public.mcp_server_version" }o--o| "public.user" : "FOREIGN KEY (#quot;createdById#quot;) REFERENCES #quot;user#quot;(id) ON DELETE SET NULL"
"public.mcp_server_publish_event" }o--|| "public.mcp_server_version" : "FOREIGN KEY (#quot;versionId#quot;) REFERENCES mcp_server_version(id) ON DELETE CASCADE"
"public.mcp_server_tool" }o--|| "public.mcp_server_version" : "FOREIGN KEY (#quot;versionId#quot;) REFERENCES mcp_server_version(id) ON DELETE CASCADE"
"public.mcp_server_tool_call" }o--o| "public.mcp_server_version" : "FOREIGN KEY (#quot;versionId#quot;) REFERENCES mcp_server_version(id) ON DELETE SET NULL"
"public.mcp_server_version" }o--|| "public.mcp_server" : "FOREIGN KEY (#quot;serverId#quot;) REFERENCES mcp_server(id) ON DELETE CASCADE"

"public.mcp_server_version" {
  json apps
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
"public.user" {
  uuid analyticsUserId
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
"public.mcp_server_publish_event" {
  timestamp_3__with_time_zone createdAt
  json dependencies
  varchar_32_ event
  integer id
  uuid serverId FK
  uuid userId FK
  uuid versionId FK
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
  varchar_16_ appEvent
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
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
