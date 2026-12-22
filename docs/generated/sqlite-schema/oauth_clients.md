# oauth_clients

## Description

<details>
<summary><strong>Table Definition</strong></summary>

```sql
CREATE TABLE "oauth_clients" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar(255) NOT NULL, "redirectUris" text NOT NULL, "grantTypes" text NOT NULL, "clientSecret" varchar(255), "clientSecretExpiresAt" bigint, "tokenEndpointAuthMethod" varchar(255) NOT NULL DEFAULT ('none'), "createdAt" datetime(3) NOT NULL DEFAULT (STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW')), "updatedAt" datetime(3) NOT NULL DEFAULT (STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW')), "isFirstParty" boolean NOT NULL DEFAULT (false), "serviceAccountId" VARCHAR CONSTRAINT "FK_oauth_clients_serviceAccountId" REFERENCES "service_account_details" ("userId") ON DELETE CASCADE CONSTRAINT "CHK_oauth_clients_owner" CHECK ("serviceAccountId" IS NULL OR "clientSecret" IS NULL))
```

</details>

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| clientSecret | varchar(255) |  | true |  |  |  |
| clientSecretExpiresAt | bigint |  | true |  |  |  |
| createdAt | datetime(3) | STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW') | false |  |  |  |
| grantTypes | TEXT |  | false |  |  |  |
| id | varchar |  | false | [mcp_server_connection](mcp_server_connection.md) [mcp_server_tool_call](mcp_server_tool_call.md) [oauth_access_tokens](oauth_access_tokens.md) [oauth_authorization_codes](oauth_authorization_codes.md) [oauth_client_credential](oauth_client_credential.md) [oauth_refresh_tokens](oauth_refresh_tokens.md) [oauth_user_consents](oauth_user_consents.md) |  |  |
| isFirstParty | boolean | false | false |  |  |  |
| name | varchar(255) |  | false |  |  |  |
| redirectUris | TEXT |  | false |  |  |  |
| serviceAccountId | VARCHAR |  | true |  | [service_account_details](service_account_details.md) |  |
| tokenEndpointAuthMethod | varchar(255) | 'none' | false |  |  |  |
| updatedAt | datetime(3) | STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW') | false |  |  |  |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| - | CHECK | CHECK ("serviceAccountId" IS NULL OR "clientSecret" IS NULL) |
| - (Foreign key ID: 0) | FOREIGN KEY | FOREIGN KEY (serviceAccountId) REFERENCES service_account_details (userId) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE |
| id | PRIMARY KEY | PRIMARY KEY (id) |
| sqlite_autoindex_oauth_clients_1 | PRIMARY KEY | PRIMARY KEY (id) |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_oauth_clients_service_account | CREATE UNIQUE INDEX "IDX_oauth_clients_service_account" ON "oauth_clients" ("serviceAccountId") WHERE "serviceAccountId" IS NOT NULL |
| sqlite_autoindex_oauth_clients_1 | PRIMARY KEY (id) |

## Relations

```mermaid
erDiagram

"mcp_server_connection" |o--|| "oauth_clients" : "FOREIGN KEY (oauthClientId) REFERENCES oauth_clients (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"mcp_server_tool_call" }o--o| "oauth_clients" : "FOREIGN KEY (oauthClientId) REFERENCES oauth_clients (id) ON UPDATE NO ACTION ON DELETE SET NULL MATCH NONE"
"oauth_access_tokens" }o--|| "oauth_clients" : "FOREIGN KEY (clientId) REFERENCES oauth_clients (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"oauth_authorization_codes" }o--|| "oauth_clients" : "FOREIGN KEY (clientId) REFERENCES oauth_clients (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"oauth_client_credential" }o--|| "oauth_clients" : "FOREIGN KEY (clientId) REFERENCES oauth_clients (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"oauth_refresh_tokens" }o--|| "oauth_clients" : "FOREIGN KEY (clientId) REFERENCES oauth_clients (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"oauth_user_consents" }o--|| "oauth_clients" : "FOREIGN KEY (clientId) REFERENCES oauth_clients (id) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"
"oauth_clients" }o--o| "service_account_details" : "FOREIGN KEY (serviceAccountId) REFERENCES service_account_details (userId) ON UPDATE NO ACTION ON DELETE CASCADE MATCH NONE"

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
"mcp_server_connection" {
  varchar_255_ clientName
  datetime_3_ firstUsedAt
  datetime_3_ lastUsedAt
  varchar oauthClientId PK
  varchar serverId PK
  varchar_16_ target PK
  varchar userId PK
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
"oauth_access_tokens" {
  varchar clientId FK
  VARCHAR credentialId FK
  BIGINT expiresAt
  VARCHAR resource
  varchar token PK
  varchar userId FK
}
"oauth_authorization_codes" {
  varchar clientId FK
  varchar_255_ code PK
  varchar codeChallenge
  varchar_255_ codeChallengeMethod
  datetime_3_ createdAt
  bigint expiresAt
  varchar redirectUri
  varchar resource
  TEXT scope
  varchar state
  datetime_3_ updatedAt
  boolean used
  varchar userId FK
}
"oauth_client_credential" {
  varchar clientId FK
  datetime_3_ createdAt
  varchar createdById FK
  datetime_3_ expiresAt
  varchar id PK
  datetime_3_ lastUsedAt
  varchar_128_ name
  datetime_3_ revokedAt
  varchar revokedById FK
  varchar_32_ type
  datetime_3_ updatedAt
  TEXT verifier
}
"oauth_refresh_tokens" {
  varchar clientId FK
  bigint consumedAt
  datetime_3_ createdAt
  bigint expiresAt
  varchar familyId
  varchar resource
  TEXT scope
  varchar_255_ token PK
  datetime_3_ updatedAt
  varchar userId FK
}
"oauth_user_consents" {
  varchar clientId FK
  bigint grantedAt
  INTEGER id
  datetime_3_ lastUsedAt
  TEXT scope
  varchar userId FK
}
"service_account_details" {
  datetime_3_ createdAt
  VARCHAR createdById FK
  TEXT description
  varchar_128_ name
  datetime_3_ updatedAt
  varchar userId PK
}
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
