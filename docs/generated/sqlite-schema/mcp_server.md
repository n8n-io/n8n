# mcp_server

## Description

<details>
<summary><strong>Table Definition</strong></summary>

```sql
CREATE TABLE "mcp_server" ("id" varchar PRIMARY KEY NOT NULL, "projectId" varchar(36) NOT NULL, "name" varchar(128) NOT NULL, "slug" varchar(128) NOT NULL, "description" text NOT NULL DEFAULT (''), "createdById" varchar, "deletedAt" datetime(3), "createdAt" datetime(3) NOT NULL DEFAULT (STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW')), "updatedAt" datetime(3) NOT NULL DEFAULT (STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW')), "draftVersionId" varchar, "publishedVersionId" varchar, "previewAccess" varchar(16) NOT NULL DEFAULT ('editors'), CONSTRAINT "CHK_mcp_server_previewAccess" CHECK ("previewAccess" IN ('editors', 'members')), CONSTRAINT "FK_6f64b29cefbc1d0aa5ae1ecc78c" FOREIGN KEY ("createdById") REFERENCES "user" ("id") ON DELETE SET NULL ON UPDATE NO ACTION, CONSTRAINT "FK_dd85c7c51f3c8137aecb1cafd34" FOREIGN KEY ("projectId") REFERENCES "project" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)
```

</details>

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| createdAt | datetime(3) | STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW') | false |  |  |  |
| createdById | varchar |  | true |  | [user](user.md) |  |
| deletedAt | datetime(3) |  | true |  |  |  |
| description | TEXT | '' | false |  |  |  |
| draftVersionId | varchar |  | true |  |  |  |
| id | varchar |  | false | [knowledge_mcp_server_file](knowledge_mcp_server_file.md) [mcp_server_block](mcp_server_block.md) [mcp_server_connection](mcp_server_connection.md) [mcp_server_event](mcp_server_event.md) [mcp_server_publish_event](mcp_server_publish_event.md) [mcp_server_reserved_slug](mcp_server_reserved_slug.md) [mcp_server_tool](mcp_server_tool.md) [mcp_server_tool_call](mcp_server_tool_call.md) [mcp_server_version](mcp_server_version.md) |  |  |
| name | varchar(128) |  | false |  |  |  |
| previewAccess | varchar(16) | 'editors' | false |  |  |  |
| projectId | varchar(36) |  | false |  | [project](project.md) |  |
| publishedVersionId | varchar |  | true |  |  |  |
| slug | varchar(128) |  | false |  |  |  |
| updatedAt | datetime(3) | STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW') | false |  |  |  |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| - | CHECK | CHECK ("previewAccess" IN ('editors', 'members')) |
| - (Foreign key ID: 0) | FOREIGN KEY | FOREIGN KEY (projectId) REFERENCES project (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| - (Foreign key ID: 1) | FOREIGN KEY | FOREIGN KEY (createdById) REFERENCES user (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE |
| id | PRIMARY KEY | PRIMARY KEY (id) |
| sqlite_autoindex_mcp_server_1 | PRIMARY KEY | PRIMARY KEY (id) |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_6f64b29cefbc1d0aa5ae1ecc78 | CREATE INDEX "IDX_6f64b29cefbc1d0aa5ae1ecc78" ON "mcp_server" ("createdById")  |
| IDX_dd85c7c51f3c8137aecb1cafd3 | CREATE INDEX "IDX_dd85c7c51f3c8137aecb1cafd3" ON "mcp_server" ("projectId")  |
| IDX_mcp_server_draftVersionId | CREATE INDEX "IDX_mcp_server_draftVersionId" ON "mcp_server" ("draftVersionId")  |
| IDX_mcp_server_publishedVersionId | CREATE INDEX "IDX_mcp_server_publishedVersionId" ON "mcp_server" ("publishedVersionId")  |
| sqlite_autoindex_mcp_server_1 | PRIMARY KEY (id) |

## Relations

```mermaid
erDiagram

"mcp_server" }o--o| "user" : "FOREIGN KEY (createdById) REFERENCES user (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE"
"knowledge_mcp_server_file" }o--|| "mcp_server" : "FOREIGN KEY (mcpServerId) REFERENCES mcp_server (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"mcp_server_block" |o--|| "mcp_server" : "FOREIGN KEY (serverId) REFERENCES mcp_server (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"mcp_server_connection" |o--|| "mcp_server" : "FOREIGN KEY (serverId) REFERENCES mcp_server (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"mcp_server_event" }o--|| "mcp_server" : "FOREIGN KEY (serverId) REFERENCES mcp_server (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"mcp_server_publish_event" }o--|| "mcp_server" : "FOREIGN KEY (serverId) REFERENCES mcp_server (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"mcp_server_reserved_slug" }o--|| "mcp_server" : "FOREIGN KEY (serverId) REFERENCES mcp_server (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"mcp_server_tool" }o--|| "mcp_server" : "FOREIGN KEY (serverId) REFERENCES mcp_server (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"mcp_server_tool_call" }o--|| "mcp_server" : "FOREIGN KEY (serverId) REFERENCES mcp_server (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"mcp_server_version" }o--|| "mcp_server" : "FOREIGN KEY (serverId) REFERENCES mcp_server (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"mcp_server" }o--|| "project" : "FOREIGN KEY (projectId) REFERENCES project (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"

"mcp_server" {
  datetime_3_ createdAt
  varchar createdById FK
  datetime_3_ deletedAt
  TEXT description
  varchar draftVersionId
  varchar id PK
  varchar_128_ name
  varchar_16_ previewAccess
  varchar_36_ projectId FK
  varchar publishedVersionId
  varchar_128_ slug
  datetime_3_ updatedAt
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
"knowledge_mcp_server_file" {
  datetime_3_ createdAt
  varchar createdById FK
  INTEGER fileSizeBytes
  varchar_16_ id PK
  varchar mcpServerId FK
  varchar_255_ mimeType
  varchar_255_ name
  varchar_36_ projectId FK
  TEXT storageKey
  varchar_2_ storedAt
  datetime_3_ updatedAt
}
"mcp_server_block" {
  datetime_3_ blockedAt
  varchar blockedById FK
  varchar serverId PK
  varchar userId PK
}
"mcp_server_connection" {
  varchar_255_ clientName
  datetime_3_ firstUsedAt
  datetime_3_ lastUsedAt
  varchar oauthClientId PK
  varchar serverId PK
  varchar_16_ target PK
  varchar userId PK
}
"mcp_server_event" {
  DATETIME_3_ createdAt
  TEXT data
  VARCHAR eventTypeId
  VARCHAR_36_ executionId
  INTEGER id
  VARCHAR_64_ name
  VARCHAR serverId FK
  VARCHAR_36_ workflowId
}
"mcp_server_publish_event" {
  datetime_3_ createdAt
  TEXT dependencies
  varchar_32_ event
  INTEGER id
  varchar serverId FK
  varchar userId FK
  varchar versionId FK
}
"mcp_server_reserved_slug" {
  datetime_3_ reservedAt
  varchar serverId FK
  varchar_128_ slug PK
}
"mcp_server_tool" {
  datetime_3_ createdAt
  TEXT description
  varchar_16_ draftSource
  varchar id PK
  varchar key
  varchar_16_ kind
  INTEGER position
  varchar serverId FK
  varchar_36_ targetId
  TEXT toolData
  varchar_64_ toolName
  datetime_3_ updatedAt
  varchar versionId FK
}
"mcp_server_tool_call" {
  varchar_255_ clientName
  INTEGER durationMs
  TEXT errorMessage
  varchar_36_ executionId
  INTEGER id
  boolean isPreview
  varchar oauthClientId FK
  varchar serverId FK
  datetime_3_ startedAt
  varchar_16_ status
  varchar_36_ targetId
  varchar toolId FK
  varchar_16_ toolKind
  varchar_64_ toolName
  varchar userId FK
  varchar versionId FK
}
"mcp_server_version" {
  datetime_3_ createdAt
  varchar createdById FK
  TEXT description
  TEXT events
  varchar id PK
  TEXT labelDescription
  varchar_128_ labelName
  varchar_128_ name
  INTEGER number
  varchar serverId FK
  varchar_128_ slug
}
"project" {
  datetime_3_ createdAt
  varchar creatorId FK
  TEXT customTelemetryTags
  varchar_512_ description
  TEXT icon
  varchar_36_ id PK
  varchar_255_ name
  varchar_36_ type
  datetime_3_ updatedAt
}
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
