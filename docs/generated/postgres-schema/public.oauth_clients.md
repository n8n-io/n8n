# public.oauth_clients

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| clientSecret | varchar(255) |  | true |  |  |  |
| clientSecretExpiresAt | bigint |  | true |  |  |  |
| createdAt | timestamp(3) with time zone | CURRENT_TIMESTAMP(3) | false |  |  |  |
| grantTypes | json |  | false |  |  |  |
| id | varchar |  | false | [public.mcp_server_connection](public.mcp_server_connection.md) [public.oauth_access_tokens](public.oauth_access_tokens.md) [public.oauth_authorization_codes](public.oauth_authorization_codes.md) [public.oauth_client_credential](public.oauth_client_credential.md) [public.oauth_refresh_tokens](public.oauth_refresh_tokens.md) [public.oauth_user_consents](public.oauth_user_consents.md) |  |  |
| isFirstParty | boolean | false | false |  |  |  |
| name | varchar(255) |  | false |  |  |  |
| redirectUris | json |  | false |  |  |  |
| serviceAccountId | uuid |  | true |  | [public.service_account_details](public.service_account_details.md) | ID of the service account that owns the client. NULL for a client that is not of a service account, for example a client that registered itself |
| tokenEndpointAuthMethod | varchar(255) | 'none'::character varying | false |  |  | Possible values: none, client_secret_basic or client_secret_post |
| trustedSourceId | varchar(36) |  | true |  | [public.trusted_source](public.trusted_source.md) | ID of the trusted source at which the client is registered. Set only for the client of a service account |
| updatedAt | timestamp(3) with time zone | CURRENT_TIMESTAMP(3) | false |  |  |  |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| CHK_oauth_clients_owner | CHECK | CHECK (((("serviceAccountId" IS NULL) AND ("trustedSourceId" IS NULL)) OR (("serviceAccountId" IS NOT NULL) AND ("trustedSourceId" IS NOT NULL) AND ("clientSecret" IS NULL)))) |
| FK_oauth_clients_serviceAccountId | FOREIGN KEY | FOREIGN KEY ("serviceAccountId") REFERENCES service_account_details("userId") ON DELETE CASCADE |
| FK_oauth_clients_trustedSourceId | FOREIGN KEY | FOREIGN KEY ("trustedSourceId") REFERENCES trusted_source(id) ON DELETE CASCADE |
| PK_c4759172d3431bae6f04e678e0d | PRIMARY KEY | PRIMARY KEY (id) |
| oauth_clients_createdAt_not_null | n | NOT NULL "createdAt" |
| oauth_clients_grantTypes_not_null | n | NOT NULL "grantTypes" |
| oauth_clients_id_not_null | n | NOT NULL id |
| oauth_clients_isFirstParty_not_null | n | NOT NULL "isFirstParty" |
| oauth_clients_name_not_null | n | NOT NULL name |
| oauth_clients_redirectUris_not_null | n | NOT NULL "redirectUris" |
| oauth_clients_tokenEndpointAuthMethod_not_null | n | NOT NULL "tokenEndpointAuthMethod" |
| oauth_clients_updatedAt_not_null | n | NOT NULL "updatedAt" |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_oauth_clients_service_account_source | CREATE UNIQUE INDEX "IDX_oauth_clients_service_account_source" ON public.oauth_clients USING btree ("serviceAccountId", "trustedSourceId") WHERE ("serviceAccountId" IS NOT NULL) |
| PK_c4759172d3431bae6f04e678e0d | CREATE UNIQUE INDEX "PK_c4759172d3431bae6f04e678e0d" ON public.oauth_clients USING btree (id) |

## Relations

```mermaid
erDiagram

"public.mcp_server_connection" }o--|| "public.oauth_clients" : "FOREIGN KEY (#quot;oauthClientId#quot;) REFERENCES oauth_clients(id) ON DELETE CASCADE"
"public.oauth_access_tokens" }o--|| "public.oauth_clients" : "FOREIGN KEY (#quot;clientId#quot;) REFERENCES oauth_clients(id) ON DELETE CASCADE"
"public.oauth_authorization_codes" }o--|| "public.oauth_clients" : "FOREIGN KEY (#quot;clientId#quot;) REFERENCES oauth_clients(id) ON DELETE CASCADE"
"public.oauth_client_credential" }o--|| "public.oauth_clients" : "FOREIGN KEY (#quot;clientId#quot;) REFERENCES oauth_clients(id) ON DELETE CASCADE"
"public.oauth_refresh_tokens" }o--|| "public.oauth_clients" : "FOREIGN KEY (#quot;clientId#quot;) REFERENCES oauth_clients(id) ON DELETE CASCADE"
"public.oauth_user_consents" }o--|| "public.oauth_clients" : "FOREIGN KEY (#quot;clientId#quot;) REFERENCES oauth_clients(id) ON DELETE CASCADE"
"public.oauth_clients" }o--o| "public.service_account_details" : "FOREIGN KEY (#quot;serviceAccountId#quot;) REFERENCES service_account_details(#quot;userId#quot;) ON DELETE CASCADE"
"public.oauth_clients" }o--o| "public.trusted_source" : "FOREIGN KEY (#quot;trustedSourceId#quot;) REFERENCES trusted_source(id) ON DELETE CASCADE"

"public.oauth_clients" {
  varchar_255_ clientSecret
  bigint clientSecretExpiresAt
  timestamp_3__with_time_zone createdAt
  json grantTypes
  varchar id
  boolean isFirstParty
  varchar_255_ name
  json redirectUris
  uuid serviceAccountId FK
  varchar_255_ tokenEndpointAuthMethod
  varchar_36_ trustedSourceId FK
  timestamp_3__with_time_zone updatedAt
}
"public.mcp_server_connection" {
  varchar_255_ clientName
  timestamp_3__with_time_zone firstUsedAt
  timestamp_3__with_time_zone lastUsedAt
  varchar oauthClientId FK
  uuid serverId FK
  uuid userId FK
}
"public.oauth_access_tokens" {
  varchar clientId FK
  varchar token
  uuid userId FK
}
"public.oauth_authorization_codes" {
  varchar clientId FK
  varchar_255_ code
  varchar codeChallenge
  varchar_255_ codeChallengeMethod
  timestamp_3__with_time_zone createdAt
  bigint expiresAt
  varchar redirectUri
  varchar resource
  json scope
  varchar state
  timestamp_3__with_time_zone updatedAt
  boolean used
  uuid userId FK
}
"public.oauth_client_credential" {
  varchar clientId FK
  timestamp_3__with_time_zone createdAt
  uuid createdById FK
  timestamp_3__with_time_zone expiresAt
  uuid id
  timestamp_3__with_time_zone lastUsedAt
  varchar_128_ name
  text secret
  varchar_32_ type
  timestamp_3__with_time_zone updatedAt
}
"public.oauth_refresh_tokens" {
  varchar clientId FK
  timestamp_3__with_time_zone createdAt
  bigint expiresAt
  varchar resource
  json scope
  varchar_255_ token
  timestamp_3__with_time_zone updatedAt
  uuid userId FK
}
"public.oauth_user_consents" {
  varchar clientId FK
  bigint grantedAt
  integer id
  json scope
  uuid userId FK
}
"public.service_account_details" {
  timestamp_3__with_time_zone createdAt
  varchar_128_ name
  timestamp_3__with_time_zone updatedAt
  uuid userId FK
}
"public.trusted_source" {
  text config
  integer configVersion
  timestamp_3__with_time_zone createdAt
  varchar_36_ discoveryClaimToken
  timestamp_3__with_time_zone discoveryClaimedAt
  timestamp_3__with_time_zone firstAuthenticatedAt
  varchar_36_ id
  varchar issuer
  timestamp_3__with_time_zone lastCheckedAt
  text lastError
  varchar_16_ managedBy
  text metadata
  varchar_128_ name
  varchar_16_ status
  varchar_32_ type
  timestamp_3__with_time_zone updatedAt
}
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
