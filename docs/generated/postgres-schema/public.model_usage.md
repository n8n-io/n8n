# public.model_usage

## Columns

| Name | Type | Default | Nullable | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | -------- | ------- | ------- |
| accountableUserId | uuid |  | true |  |  | User the call counts against: who started the run, else who published the workflow |
| agentId | varchar(36) |  | true |  |  | Agent of the call. NULL outside an agent |
| cacheReadTokens | integer | 0 | false |  |  | Input tokens read from the prompt cache. Part of inputTokens |
| cacheWriteLongTtlTokens | integer | 0 | false |  |  | Cache writes with the long (1 hour) lifetime. Part of cacheWriteTokens |
| cacheWriteTokens | integer | 0 | false |  |  | Input tokens written to the prompt cache. Part of inputTokens |
| callId | varchar(64) |  | false |  |  | Call identity: a SHA-256 of the provider call, else a UUIDv7. The same call always gets the same ID |
| callerType | varchar(32) |  | false |  |  | What made the call: a workflow node, an agent, the n8n Assistant, or unknown |
| capturedBy | varchar(32) |  | true |  |  | Capture point that saw the call: LangChain, the AI SDK, or an HTTP request. For diagnostics only |
| credentialId | varchar(36) |  | true |  |  | Credential that paid for the call. NULL when n8n manages the key |
| durationMs | integer |  | true |  |  | Duration of the call in milliseconds. NULL without startedAt |
| estimatedCostUsd | double precision |  | true |  |  | Estimated cost in USD from the price catalog. NULL until priced |
| executionId | varchar(36) |  | true |  |  | Execution of the call. NULL outside a workflow. Kept after the execution is deleted |
| executionMode | varchar(32) |  | true |  |  | Mode of the run that started the work, such as manual, trigger or webhook |
| finishedAt | timestamp(3) with time zone |  | false |  |  | When the call finished |
| inputTokens | integer | 0 | false |  |  | All input tokens, cache reads and writes included |
| managedBy | varchar(32) |  | true |  |  | Who manages the key when no credential paid: Gateway credits, or the n8n Assistant |
| model | varchar(255) |  | false |  |  | Model that answered, as the response reports it |
| nodeName | text |  | true |  |  | Name of the node that made the call. NULL outside a node |
| nodeType | text |  | true |  |  | Type of the node that made the call. NULL outside a node |
| outputTokens | integer | 0 | false |  |  | All output tokens, reasoning included |
| priced | boolean | false | false |  |  | Whether estimatedCostUsd is set. Unpriced calls get a price later |
| projectId | varchar(36) |  | true |  |  | Project of the call. Kept after the project is deleted |
| provider | varchar(64) |  | false |  |  | Provider host ID of the price catalog, such as openai or aws-bedrock |
| providerResponseId | varchar(255) |  | true |  |  | Response ID of the provider, such as chatcmpl-... or msg_... |
| reasoningTokens | integer | 0 | false |  |  | Reasoning tokens. Part of outputTokens |
| startedAt | timestamp(3) with time zone |  | true |  |  | When the call started. NULL when the capture point does not know it |
| threadId | varchar(128) |  | true |  |  | Conversation thread of the call. NULL outside a conversation |
| units | json |  | true |  |  | Usage that is not tokens, as a map of unit to count, such as {"webSearchCall": 2} |
| usageEstimated | boolean | false | false |  |  | Whether n8n estimated the tokens because the response did not report them |
| userId | uuid |  | true |  |  | User who started the work. NULL for a production run. Kept after the user is deleted |
| workflowId | varchar(36) |  | true |  |  | Workflow of the call. NULL outside a workflow. Kept after the workflow is deleted |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| CHK_model_usage_callerType | CHECK | CHECK ((("callerType")::text = ANY ((ARRAY['node'::character varying, 'agent'::character varying, 'instance-ai'::character varying, 'unknown'::character varying])::text[]))) |
| CHK_model_usage_capturedBy | CHECK | CHECK ((("capturedBy")::text = ANY ((ARRAY['langchain'::character varying, 'ai-sdk'::character varying, 'http'::character varying])::text[]))) |
| CHK_model_usage_managedBy | CHECK | CHECK ((("managedBy")::text = ANY ((ARRAY['aiGateway'::character varying, 'assistant'::character varying])::text[]))) |
| PK_f1ffdb611eaa020d30bae59494e | PRIMARY KEY | PRIMARY KEY ("callId") |
| model_usage_cacheReadTokens_not_null | n | NOT NULL "cacheReadTokens" |
| model_usage_cacheWriteLongTtlTokens_not_null | n | NOT NULL "cacheWriteLongTtlTokens" |
| model_usage_cacheWriteTokens_not_null | n | NOT NULL "cacheWriteTokens" |
| model_usage_callId_not_null | n | NOT NULL "callId" |
| model_usage_callerType_not_null | n | NOT NULL "callerType" |
| model_usage_finishedAt_not_null | n | NOT NULL "finishedAt" |
| model_usage_inputTokens_not_null | n | NOT NULL "inputTokens" |
| model_usage_model_not_null | n | NOT NULL model |
| model_usage_outputTokens_not_null | n | NOT NULL "outputTokens" |
| model_usage_priced_not_null | n | NOT NULL priced |
| model_usage_provider_not_null | n | NOT NULL provider |
| model_usage_reasoningTokens_not_null | n | NOT NULL "reasoningTokens" |
| model_usage_usageEstimated_not_null | n | NOT NULL "usageEstimated" |

## Indexes

| Name | Definition |
| ---- | ---------- |
| IDX_d0301f484ebc88e29df3d42c99 | CREATE INDEX "IDX_d0301f484ebc88e29df3d42c99" ON public.model_usage USING btree ("finishedAt") |
| IDX_model_usage_unpriced | CREATE INDEX "IDX_model_usage_unpriced" ON public.model_usage USING btree ("callId") WHERE (priced = false) |
| PK_f1ffdb611eaa020d30bae59494e | CREATE UNIQUE INDEX "PK_f1ffdb611eaa020d30bae59494e" ON public.model_usage USING btree ("callId") |

## Relations

```mermaid
erDiagram


"public.model_usage" {
  uuid accountableUserId
  varchar_36_ agentId
  integer cacheReadTokens
  integer cacheWriteLongTtlTokens
  integer cacheWriteTokens
  varchar_64_ callId
  varchar_32_ callerType
  varchar_32_ capturedBy
  varchar_36_ credentialId
  integer durationMs
  double_precision estimatedCostUsd
  varchar_36_ executionId
  varchar_32_ executionMode
  timestamp_3__with_time_zone finishedAt
  integer inputTokens
  varchar_32_ managedBy
  varchar_255_ model
  text nodeName
  text nodeType
  integer outputTokens
  boolean priced
  varchar_36_ projectId
  varchar_64_ provider
  varchar_255_ providerResponseId
  integer reasoningTokens
  timestamp_3__with_time_zone startedAt
  varchar_128_ threadId
  json units
  boolean usageEstimated
  uuid userId
  varchar_36_ workflowId
}
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
