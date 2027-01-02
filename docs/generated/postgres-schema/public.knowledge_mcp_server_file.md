# public.knowledge_mcp_server_file

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| createdAt | timestamp(3) with time zone | CURRENT_TIMESTAMP(3) | false |  |  |  |
| createdById | uuid |  | true |  | [public.user](public.user.md) | Author. NULL after the author is deleted |
| fileSizeBytes | integer |  | false |  |  | Uploaded file size in bytes |
| id | varchar(16) |  | false |  |  | Application-generated n8n nano ID |
| mcpServerId | uuid |  | false |  | [public.mcp_server](public.mcp_server.md) | Custom MCP server that serves this file |
| mimeType | varchar(255) |  | false |  |  |  |
| name | varchar(255) |  | false |  |  |  |
| projectId | varchar(36) |  | false |  | [public.project](public.project.md) | Project of the server. A server never moves to another project |
| storageKey | text |  | false |  |  | Key addressing the bytes within storedAt: a binary_data.fileId for db, a byte-store key otherwise. Not a foreign key |
| storedAt | varchar(2) | 'db'::character varying | false |  |  | Where the file bytes live: 'db' (binary_data table), or a blob-storage backend ('fs', 's3', 'az') |
| updatedAt | timestamp(3) with time zone | CURRENT_TIMESTAMP(3) | false |  |  |  |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| CHK_knowledge_mcp_server_file_storedAt | CHECK | CHECK ((("storedAt")::text = ANY ((ARRAY['db'::character varying, 'fs'::character varying, 's3'::character varying, 'az'::character varying])::text[]))) |
| FK_206acf12c33f48fc00b6b29b98f | FOREIGN KEY | FOREIGN KEY ("createdById") REFERENCES "user"(id) ON DELETE SET NULL |
| FK_465a97d72ab374de15a00a3fcdd | FOREIGN KEY | FOREIGN KEY ("mcpServerId") REFERENCES mcp_server(id) ON DELETE CASCADE |
| FK_db2f55f817c42125053d939f310 | FOREIGN KEY | FOREIGN KEY ("projectId") REFERENCES project(id) ON DELETE CASCADE |
| PK_06879ef9edd0ea6a1be6fd7dbc4 | PRIMARY KEY | PRIMARY KEY (id) |
| knowledge_mcp_server_file_createdAt_not_null | n | NOT NULL "createdAt" |
| knowledge_mcp_server_file_fileSizeBytes_not_null | n | NOT NULL "fileSizeBytes" |
| knowledge_mcp_server_file_id_not_null | n | NOT NULL id |
| knowledge_mcp_server_file_mcpServerId_not_null | n | NOT NULL "mcpServerId" |
| knowledge_mcp_server_file_mimeType_not_null | n | NOT NULL "mimeType" |
| knowledge_mcp_server_file_name_not_null | n | NOT NULL name |
| knowledge_mcp_server_file_projectId_not_null | n | NOT NULL "projectId" |
| knowledge_mcp_server_file_storageKey_not_null | n | NOT NULL "storageKey" |
| knowledge_mcp_server_file_storedAt_not_null | n | NOT NULL "storedAt" |
| knowledge_mcp_server_file_updatedAt_not_null | n | NOT NULL "updatedAt" |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_7bc975cbe1495fddd2baf9b30b | CREATE UNIQUE INDEX "IDX_7bc975cbe1495fddd2baf9b30b" ON public.knowledge_mcp_server_file USING btree ("mcpServerId", name) |
| IDX_aeca4388f0bf3b6078a0444d12 | CREATE INDEX "IDX_aeca4388f0bf3b6078a0444d12" ON public.knowledge_mcp_server_file USING btree ("mcpServerId", "createdAt") |
| IDX_db2f55f817c42125053d939f31 | CREATE INDEX "IDX_db2f55f817c42125053d939f31" ON public.knowledge_mcp_server_file USING btree ("projectId") |
| PK_06879ef9edd0ea6a1be6fd7dbc4 | CREATE UNIQUE INDEX "PK_06879ef9edd0ea6a1be6fd7dbc4" ON public.knowledge_mcp_server_file USING btree (id) |

## Relations

```mermaid
erDiagram

"public.knowledge_mcp_server_file" }o--o| "public.user" : "FOREIGN KEY (#quot;createdById#quot;) REFERENCES #quot;user#quot;(id) ON DELETE SET NULL"
"public.knowledge_mcp_server_file" }o--|| "public.mcp_server" : "FOREIGN KEY (#quot;mcpServerId#quot;) REFERENCES mcp_server(id) ON DELETE CASCADE"
"public.knowledge_mcp_server_file" }o--|| "public.project" : "FOREIGN KEY (#quot;projectId#quot;) REFERENCES project(id) ON DELETE CASCADE"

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
