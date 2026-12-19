# Instance MCP queries for BigQuery

Use GoogleSQL in `n8n-telemetry` (EU). Each query covers the last **7 × 24 hours**, up to but not including now. `_PARTITIONDATE` limits the ingestion partitions. `timestamp` selects the events. One server is one `instance_id`.

These examples adapt the [PostHog MCP questions](https://posthog.com/docs/mcp-analytics/queries) to the n8n telemetry pipeline. Events require diagnostics. Calls that fail authentication or protocol validation before the tool handler do not count. The duration starts at the handler, not at the client. It excludes network delivery. A successful MCP response does not prove that the user's task succeeded.

## Available today: top jobs, failure rate and p95

This query ranks logical jobs per server. The failure rate counts `false` among known results. It cannot separate cancellations. The p95 is the approximate MCP call duration in milliseconds. Remove `QUALIFY` to see all jobs.

```sql
SELECT instance_id, tool_name, COUNT(*) AS calls, COUNT(results_success) AS known_results,
  COUNT(duration_ms) AS timed_calls,
  SAFE_DIVIDE(COUNTIF(NOT results_success), COUNT(results_success)) AS failure_rate,
  APPROX_QUANTILES(duration_ms, 100)[OFFSET(95)] AS p95_ms
FROM `rudder_schema.user_called_mcp_tool`
WHERE _PARTITIONDATE >= DATE_SUB(CURRENT_DATE(), INTERVAL 7 DAY)
  AND timestamp >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 7 DAY)
  AND timestamp < CURRENT_TIMESTAMP() AND instance_id IS NOT NULL
GROUP BY instance_id, tool_name
QUALIFY ROW_NUMBER() OVER (PARTITION BY instance_id ORDER BY calls DESC, tool_name) <= 10
ORDER BY instance_id, calls DESC;
```

If `timed_calls` is zero, p95 is unknown. Historical data cannot supply missing durations.

## Optional client metadata

The server does not store sessions. It reads each request independently. Clients that send their identity only at initialization have unknown brand on later calls. Do not join a call to the user's last handshake. Two clients can use the same account.

Clients can send these optional fields in `params._meta` on tool calls. They do not change permissions. Do not send prompts, search terms or resource names.

- `n8n.io/conversationId`: a random UUID v4. Reuse it only in the same conversation. The server hashes it with the caller and client context.
- `n8n.io/intent`: `explore`, `build`, `debug`, `run`, `publish` or `manage`.
- `n8n.io/missingCapability`: `file_upload`, `file_download`, `credentials`, `node_options`, `workflow`, `agent`, `data_table`, `project`, `knowledge`, `app`, `custom_server` or `other`. Report once per unmet request.

These are n8n extensions. Without client support, only the operation fallback and observed discovery gaps are available. Unrecognized labels are ignored. The server does not request form input today. Response actions only appear if the SDK supplies them; sets over 128 actions are omitted.

## After rollout: protocol and client data

Wait for the new columns and, for query 6, the list event table. Use a window with complete coverage. Paste this `WITH` clause before **one** query below. It excludes older calls without a protocol tool name. The array fields contain JSON text.

```sql
WITH calls AS (
  SELECT timestamp, instance_id, wire_tool_name, tool_name, outcome, duration_ms,
    client_brand, client_type, protocol_version, conversation_key, intent, intent_source,
    missing_capability, discovery_total, JSON_VALUE_ARRAY(discovered_names) AS discovered,
    JSON_VALUE_ARRAY(client_capabilities) AS capabilities, JSON_VALUE_ARRAY(input_actions) AS actions
  FROM `rudder_schema.user_called_mcp_tool`
  WHERE _PARTITIONDATE >= DATE_SUB(CURRENT_DATE(), INTERVAL 7 DAY)
    AND timestamp >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 7 DAY)
    AND timestamp < CURRENT_TIMESTAMP() AND instance_id IS NOT NULL AND wire_tool_name IS NOT NULL
)
```

### 1–3. Top protocol tools per server, error rate and p95

`wire_tool_name` is the tool in `tools/call`, such as `read_operation`. `tool_name` is the logical job, such as `export_data_table_csv`. To rank jobs instead, replace `wire_tool_name` with `tool_name` in this query only. Count cancellations separately from errors.

```sql
SELECT instance_id, wire_tool_name, COUNT(*) AS total,
  SAFE_DIVIDE(COUNTIF(outcome = 'error'), COUNTIF(outcome IN ('success', 'error'))) AS error_rate,
  COUNTIF(outcome = 'cancelled') AS cancellations,
  APPROX_QUANTILES(duration_ms, 100)[OFFSET(95)] AS p95_ms
FROM calls
GROUP BY instance_id, wire_tool_name
QUALIFY ROW_NUMBER() OVER (PARTITION BY instance_id ORDER BY total DESC, wire_tool_name) <= 10
ORDER BY instance_id, total DESC;
```

### 4. Intent by source

`client` means that the client supplied an intent category. `operation` means that n8n used the operation name as a fallback.

```sql
SELECT intent_source, intent, COUNT(*) AS total
FROM calls GROUP BY intent_source, intent ORDER BY total DESC;
```

### 5. Active opt-in conversations per client

`conversation_key` is a scoped hash of the optional UUID in `params._meta['n8n.io/conversationId']`. Count only conversations with a tool call in the window. This is not a count of all sessions.

```sql
SELECT instance_id, client_brand, client_type, COUNT(DISTINCT conversation_key) AS conversations,
  COUNT(*) AS total, COUNTIF(conversation_key IS NULL) AS calls_without_id
FROM calls GROUP BY instance_id, client_brand, client_type ORDER BY conversations DESC;
```

### 6. Advertised tools with no calls

Compare `tools/list` with protocol calls on the same server in the window, not with logical jobs.

```sql
SELECT DISTINCT l.instance_id, advertised
FROM `rudder_schema.mcp_client_listed_tools` AS l
CROSS JOIN UNNEST(JSON_VALUE_ARRAY(l.listed_tool_names)) AS advertised
LEFT JOIN calls AS c ON c.instance_id = l.instance_id AND c.wire_tool_name = advertised
WHERE l._PARTITIONDATE >= DATE_SUB(CURRENT_DATE(), INTERVAL 7 DAY)
  AND l.timestamp >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 7 DAY)
  AND l.timestamp < CURRENT_TIMESTAMP() AND l.instance_id IS NOT NULL AND c.instance_id IS NULL;
```

### 7. Missing capabilities that clients requested

Count explicit reports only. A failed call does not imply a missing capability.

```sql
SELECT missing_capability, COUNT(*) AS reports, COUNT(DISTINCT instance_id) AS servers
FROM calls WHERE missing_capability IS NOT NULL
GROUP BY missing_capability ORDER BY reports DESC;
```

### 8. Elicitation responses

Count each `accept`, `decline` or `cancel`, including repeats in one call. An input response is not a call outcome.

```sql
SELECT tool_name, response, COUNT(*) AS responses
FROM calls CROSS JOIN UNNEST(actions) AS response
GROUP BY tool_name, response ORDER BY responses DESC;
```

### 9–10. Filter by declared capability and measure its share

`NULL` means no declaration was observed. `[]` means the declaration had no recognized labels. Neither proves lack of support. The denominator for the share is calls with a declaration, not unique clients.

```sql
SELECT wire_tool_name, COUNT(*) AS total
FROM calls WHERE 'elicitation.form' IN UNNEST(capabilities)
GROUP BY wire_tool_name ORDER BY total DESC;
```

```sql
SELECT client_brand, COUNT(*) AS total, COUNTIF(capabilities IS NULL) AS unknown_calls,
  SAFE_DIVIDE(COUNTIF('elicitation.form' IN UNNEST(capabilities)),
    COUNTIF(capabilities IS NOT NULL)) AS form_share
FROM calls GROUP BY client_brand ORDER BY total DESC;
```

### 11. Daily calls by client and tool

Keep unknown clients in the results. A brand is not a unique client ID.

```sql
SELECT DATE(timestamp) AS day_utc, client_brand, client_type, protocol_version,
  wire_tool_name, tool_name, COUNT(*) AS total
FROM calls
GROUP BY day_utc, client_brand, client_type, protocol_version, wire_tool_name, tool_name
ORDER BY day_utc DESC, total DESC;
```

### Discovery gaps

Use the total match count for zero-result searches. An empty page can have matches on other pages.

```sql
SELECT COUNT(*) AS searches, COUNTIF(discovery_total = 0) AS no_matches
FROM calls WHERE discovery_total IS NOT NULL;
```

Compare names on returned pages or exact schemas with logical jobs, not protocol tools. This checks the same server and window, not the order of events or the caller.

```sql
SELECT DISTINCT d.instance_id, job
FROM calls AS d CROSS JOIN UNNEST(d.discovered) AS job
LEFT JOIN calls AS c ON c.instance_id = d.instance_id AND c.tool_name = job
WHERE c.instance_id IS NULL;
```
