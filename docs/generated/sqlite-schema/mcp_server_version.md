# mcp_server_version

## Description

<details>
<summary><strong>Table Definition</strong></summary>

```sql
CREATE TABLE "mcp_server_version" ("id" varchar PRIMARY KEY NOT NULL, "serverId" varchar NOT NULL, "number" integer, "name" varchar(128) NOT NULL, "slug" varchar(128) NOT NULL, "description" text NOT NULL DEFAULT (''), "labelName" varchar(128), "labelDescription" text, "createdById" varchar, "createdAt" datetime(3) NOT NULL DEFAULT (STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW')), "apps" TEXT, CONSTRAINT "FK_f63f440a3a0f6a0dac1ee254a56" FOREIGN KEY ("serverId") REFERENCES "mcp_server" ("id") ON DELETE CASCADE, CONSTRAINT "FK_5966b3294bda8c8ae7aaba6934e" FOREIGN KEY ("createdById") REFERENCES "user" ("id") ON DELETE SET NULL)
```

</details>

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| apps | TEXT |  | true |  |  |  |
| createdAt | datetime(3) | STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW') | false |  |  |  |
| createdById | varchar |  | true |  | [user](user.md) |  |
| description | TEXT | '' | false |  |  |  |
| id | varchar |  | false | [mcp_server_publish_event](mcp_server_publish_event.md) [mcp_server_tool](mcp_server_tool.md) [mcp_server_tool_call](mcp_server_tool_call.md) |  |  |
| labelDescription | TEXT |  | true |  |  |  |
| labelName | varchar(128) |  | true |  |  |  |
| name | varchar(128) |  | false |  |  |  |
| number | INTEGER |  | true |  |  |  |
| serverId | varchar |  | false |  | [mcp_server](mcp_server.md) |  |
| slug | varchar(128) |  | false |  |  |  |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| - (Foreign key ID: 0) | FOREIGN KEY | FOREIGN KEY (createdById) REFERENCES user (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE |
| - (Foreign key ID: 1) | FOREIGN KEY | FOREIGN KEY (serverId) REFERENCES mcp_server (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| id | PRIMARY KEY | PRIMARY KEY (id) |
| sqlite_autoindex_mcp_server_version_1 | PRIMARY KEY | PRIMARY KEY (id) |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_1c98086264259fb263eb83fe87 | CREATE UNIQUE INDEX "IDX_1c98086264259fb263eb83fe87" ON "mcp_server_version" ("serverId", "number")  |
| IDX_5966b3294bda8c8ae7aaba6934 | CREATE INDEX "IDX_5966b3294bda8c8ae7aaba6934" ON "mcp_server_version" ("createdById")  |
| IDX_bb1359069b0277442d354a5817 | CREATE INDEX "IDX_bb1359069b0277442d354a5817" ON "mcp_server_version" ("slug")  |
| sqlite_autoindex_mcp_server_version_1 | PRIMARY KEY (id) |

## Relations

```mermaid
erDiagram

"mcp_server_version" }o--o| "user" : "FOREIGN KEY (createdById) REFERENCES user (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE"
"mcp_server_publish_event" }o--|| "mcp_server_version" : "FOREIGN KEY (versionId) REFERENCES mcp_server_version (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"mcp_server_tool" }o--|| "mcp_server_version" : "FOREIGN KEY (versionId) REFERENCES mcp_server_version (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"mcp_server_tool_call" }o--o| "mcp_server_version" : "FOREIGN KEY (versionId) REFERENCES mcp_server_version (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE"
"mcp_server_version" }o--|| "mcp_server" : "FOREIGN KEY (serverId) REFERENCES mcp_server (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"

"mcp_server_version" {
  TEXT apps
  datetime_3_ createdAt
  varchar createdById FK
  TEXT description
  varchar id PK
  TEXT labelDescription
  varchar_128_ labelName
  varchar_128_ name
  INTEGER number
  varchar serverId FK
  varchar_128_ slug
}
"user" {
  VARCHAR_36_ analyticsUserId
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
"mcp_server_publish_event" {
  datetime_3_ createdAt
  TEXT dependencies
  varchar_32_ event
  INTEGER id
  varchar serverId FK
  varchar userId FK
  varchar versionId FK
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
  VARCHAR_16_ appEvent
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
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
