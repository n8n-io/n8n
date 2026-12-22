# mcp_server_tool_call

## Description

<details>
<summary><strong>Table Definition</strong></summary>

```sql
CREATE TABLE "mcp_server_tool_call" ("id" integer PRIMARY KEY NOT NULL, "serverId" varchar NOT NULL, "toolId" varchar, "toolName" varchar(64) NOT NULL, "toolKind" varchar(16) NOT NULL, "targetId" varchar(36), "userId" varchar, "oauthClientId" varchar, "clientName" varchar(255) NOT NULL, "status" varchar(16) NOT NULL, "durationMs" integer NOT NULL, "executionId" varchar(36), "errorMessage" text, "startedAt" datetime(3) NOT NULL DEFAULT (STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW')), "versionId" varchar, "isPreview" boolean NOT NULL DEFAULT (false), "appEvent" VARCHAR(16), CONSTRAINT "CHK_mcp_server_tool_call_toolKind" CHECK (("toolKind" IN ('workflow', 'node', 'agent', 'skill'))), CONSTRAINT "CHK_mcp_server_tool_call_status" CHECK (("status" IN ('success', 'error', 'unfinished'))), CONSTRAINT "FK_29fac15a0c61fd77fe2c0b5bf44" FOREIGN KEY ("oauthClientId") REFERENCES "oauth_clients" ("id") ON DELETE SET NULL ON UPDATE NO ACTION, CONSTRAINT "FK_6c1ca8e2b27fda7624b2e0888d7" FOREIGN KEY ("userId") REFERENCES "user" ("id") ON DELETE SET NULL ON UPDATE NO ACTION, CONSTRAINT "FK_18ad188e9975d252128e1097007" FOREIGN KEY ("toolId") REFERENCES "mcp_server_tool" ("id") ON DELETE SET NULL ON UPDATE NO ACTION, CONSTRAINT "FK_44f4821858f73c1871d000f8e7a" FOREIGN KEY ("serverId") REFERENCES "mcp_server" ("id") ON DELETE CASCADE ON UPDATE NO ACTION, CONSTRAINT "FK_628399d45a7347f3f47f170f4a2" FOREIGN KEY ("versionId") REFERENCES "mcp_server_version" ("id") ON DELETE SET NULL)
```

</details>

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| appEvent | VARCHAR(16) |  | true |  |  |  |
| clientName | varchar(255) |  | false |  |  |  |
| durationMs | INTEGER |  | false |  |  |  |
| errorMessage | TEXT |  | true |  |  |  |
| executionId | varchar(36) |  | true |  |  |  |
| id | INTEGER |  | false |  |  |  |
| isPreview | boolean | false | false |  |  |  |
| oauthClientId | varchar |  | true |  | [oauth_clients](oauth_clients.md) |  |
| serverId | varchar |  | false |  | [mcp_server](mcp_server.md) |  |
| startedAt | datetime(3) | STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW') | false |  |  |  |
| status | varchar(16) |  | false |  |  |  |
| targetId | varchar(36) |  | true |  |  |  |
| toolId | varchar |  | true |  | [mcp_server_tool](mcp_server_tool.md) |  |
| toolKind | varchar(16) |  | false |  |  |  |
| toolName | varchar(64) |  | false |  |  |  |
| userId | varchar |  | true |  | [user](user.md) |  |
| versionId | varchar |  | true |  | [mcp_server_version](mcp_server_version.md) |  |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| - | CHECK | CHECK (("toolKind" IN ('workflow', 'node', 'agent', 'skill'))) |
| - | CHECK | CHECK (("status" IN ('success', 'error', 'unfinished'))) |
| - (Foreign key ID: 0) | FOREIGN KEY | FOREIGN KEY (versionId) REFERENCES mcp_server_version (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE |
| - (Foreign key ID: 1) | FOREIGN KEY | FOREIGN KEY (serverId) REFERENCES mcp_server (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| - (Foreign key ID: 2) | FOREIGN KEY | FOREIGN KEY (toolId) REFERENCES mcp_server_tool (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE |
| - (Foreign key ID: 3) | FOREIGN KEY | FOREIGN KEY (userId) REFERENCES user (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE |
| - (Foreign key ID: 4) | FOREIGN KEY | FOREIGN KEY (oauthClientId) REFERENCES oauth_clients (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE |
| id | PRIMARY KEY | PRIMARY KEY (id) |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_110df42f5591dbb48d0bbda4ec | CREATE INDEX "IDX_110df42f5591dbb48d0bbda4ec" ON "mcp_server_tool_call" ("serverId", "startedAt", "id")  |
| IDX_18ad188e9975d252128e109700 | CREATE INDEX "IDX_18ad188e9975d252128e109700" ON "mcp_server_tool_call" ("toolId")  |
| IDX_29fac15a0c61fd77fe2c0b5bf4 | CREATE INDEX "IDX_29fac15a0c61fd77fe2c0b5bf4" ON "mcp_server_tool_call" ("oauthClientId")  |
| IDX_44155d3ec8733193ec47d233ac | CREATE INDEX "IDX_44155d3ec8733193ec47d233ac" ON "mcp_server_tool_call" ("serverId", "status", "id")  |
| IDX_6c1ca8e2b27fda7624b2e0888d | CREATE INDEX "IDX_6c1ca8e2b27fda7624b2e0888d" ON "mcp_server_tool_call" ("userId")  |
| IDX_7f42993460a22186d3c6e6926b | CREATE INDEX "IDX_7f42993460a22186d3c6e6926b" ON "mcp_server_tool_call" ("serverId", "durationMs", "id")  |
| IDX_8e6ac48653f0e81a3a1c2adb2e | CREATE INDEX "IDX_8e6ac48653f0e81a3a1c2adb2e" ON "mcp_server_tool_call" ("startedAt")  |
| IDX_d9f0af248f53a307dda2cb3001 | CREATE INDEX "IDX_d9f0af248f53a307dda2cb3001" ON "mcp_server_tool_call" ("serverId", "toolName", "id")  |
| IDX_mcp_server_tool_call_serverId_isPreview_id | CREATE INDEX "IDX_mcp_server_tool_call_serverId_isPreview_id" ON "mcp_server_tool_call" ("serverId", "isPreview", "id")  |
| IDX_mcp_server_tool_call_versionId | CREATE INDEX "IDX_mcp_server_tool_call_versionId" ON "mcp_server_tool_call" ("versionId")  |

## Relations

```mermaid
erDiagram

"mcp_server_tool_call" }o--o| "oauth_clients" : "FOREIGN KEY (oauthClientId) REFERENCES oauth_clients (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE"
"mcp_server_tool_call" }o--|| "mcp_server" : "FOREIGN KEY (serverId) REFERENCES mcp_server (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"mcp_server_tool_call" }o--o| "mcp_server_tool" : "FOREIGN KEY (toolId) REFERENCES mcp_server_tool (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE"
"mcp_server_tool_call" }o--o| "user" : "FOREIGN KEY (userId) REFERENCES user (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE"
"mcp_server_tool_call" }o--o| "mcp_server_version" : "FOREIGN KEY (versionId) REFERENCES mcp_server_version (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE"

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
"oauth_clients" {
  varchar_255_ clientSecret
  bigint clientSecretExpiresAt
  datetime_3_ createdAt
  TEXT grantTypes
  varchar id PK
  boolean isFirstParty
  varchar_255_ name
  TEXT redirectUris
  VARCHAR serviceAccountId FK
  varchar_255_ tokenEndpointAuthMethod
  datetime_3_ updatedAt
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
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
