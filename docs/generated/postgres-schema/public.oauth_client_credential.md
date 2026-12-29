# public.oauth_client_credential

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| clientId | varchar |  | false |  | [public.oauth_clients](public.oauth_clients.md) | ID of the client in oauth_clients |
| createdAt | timestamp(3) with time zone | CURRENT_TIMESTAMP(3) | false |  |  |  |
| createdById | uuid |  | true |  | [public.user](public.user.md) | ID of the user who created the credential. NULL when n8n created it, or when the user was deleted |
| expiresAt | timestamp(3) with time zone |  | true |  |  | Time after which the credential is not valid. NULL means it does not expire |
| id | uuid |  | false | [public.oauth_access_tokens](public.oauth_access_tokens.md) |  | UUIDv7 that the application generates |
| lastUsedAt | timestamp(3) with time zone |  | true |  |  | Time of the last successful login with the credential. NULL if never used |
| name | varchar(128) |  | false |  |  | Name that an admin gives the credential |
| revokedAt | timestamp(3) with time zone |  | true |  |  | Time when the credential was revoked. NULL means it is not revoked |
| revokedById | uuid |  | true |  | [public.user](public.user.md) | ID of the user who revoked the credential. NULL when it is not revoked, when n8n revoked it, or when the user was deleted |
| type | varchar(32) |  | false |  |  | Type of the credential. Possible values: client_secret |
| updatedAt | timestamp(3) with time zone | CURRENT_TIMESTAMP(3) | false |  |  |  |
| verifier | text |  | false |  |  | What the server checks a presented credential against. For client_secret, the hex SHA-256 hash of the secret |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| CHK_oauth_client_credential_revoked | CHECK | CHECK ((("revokedById" IS NULL) OR ("revokedAt" IS NOT NULL))) |
| FK_oauth_client_credential_clientId | FOREIGN KEY | FOREIGN KEY ("clientId") REFERENCES oauth_clients(id) ON DELETE CASCADE |
| FK_oauth_client_credential_createdById | FOREIGN KEY | FOREIGN KEY ("createdById") REFERENCES "user"(id) ON DELETE SET NULL |
| FK_oauth_client_credential_revokedById | FOREIGN KEY | FOREIGN KEY ("revokedById") REFERENCES "user"(id) ON DELETE SET NULL |
| PK_89480ee5b5a80d83e15624a52ab | PRIMARY KEY | PRIMARY KEY (id) |
| oauth_client_credential_clientId_not_null | n | NOT NULL "clientId" |
| oauth_client_credential_createdAt_not_null | n | NOT NULL "createdAt" |
| oauth_client_credential_id_not_null | n | NOT NULL id |
| oauth_client_credential_name_not_null | n | NOT NULL name |
| oauth_client_credential_type_not_null | n | NOT NULL type |
| oauth_client_credential_updatedAt_not_null | n | NOT NULL "updatedAt" |
| oauth_client_credential_verifier_not_null | n | NOT NULL verifier |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_5014527d1e1f1b0018088fc737 | CREATE INDEX "IDX_5014527d1e1f1b0018088fc737" ON public.oauth_client_credential USING btree ("clientId") |
| IDX_58ba3e2f6b60a20c060b3f55cc | CREATE INDEX "IDX_58ba3e2f6b60a20c060b3f55cc" ON public.oauth_client_credential USING btree ("revokedById") |
| IDX_7f0d4ff97c877d38509f1e32ca | CREATE INDEX "IDX_7f0d4ff97c877d38509f1e32ca" ON public.oauth_client_credential USING btree ("createdById") |
| PK_89480ee5b5a80d83e15624a52ab | CREATE UNIQUE INDEX "PK_89480ee5b5a80d83e15624a52ab" ON public.oauth_client_credential USING btree (id) |

## Relations

```mermaid
erDiagram

"public.oauth_client_credential" }o--|| "public.oauth_clients" : "FOREIGN KEY (#quot;clientId#quot;) REFERENCES oauth_clients(id) ON DELETE CASCADE"
"public.oauth_client_credential" }o--o| "public.user" : "FOREIGN KEY (#quot;createdById#quot;) REFERENCES #quot;user#quot;(id) ON DELETE SET NULL"
"public.oauth_access_tokens" }o--o| "public.oauth_client_credential" : "FOREIGN KEY (#quot;credentialId#quot;) REFERENCES oauth_client_credential(id) ON DELETE CASCADE"
"public.oauth_client_credential" }o--o| "public.user" : "FOREIGN KEY (#quot;revokedById#quot;) REFERENCES #quot;user#quot;(id) ON DELETE SET NULL"

"public.oauth_client_credential" {
  varchar clientId FK
  timestamp_3__with_time_zone createdAt
  uuid createdById FK
  timestamp_3__with_time_zone expiresAt
  uuid id
  timestamp_3__with_time_zone lastUsedAt
  varchar_128_ name
  timestamp_3__with_time_zone revokedAt
  uuid revokedById FK
  varchar_32_ type
  timestamp_3__with_time_zone updatedAt
  text verifier
}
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
"public.oauth_access_tokens" {
  varchar clientId FK
  uuid credentialId FK
  bigint expiresAt
  varchar resource
  varchar token
  uuid userId FK
}
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
