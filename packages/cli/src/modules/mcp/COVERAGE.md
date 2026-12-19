# Instance MCP coverage

Use `tools/list` for direct tools. For other operations, call `discover_operations` with `query`, then `name`. Send `{name, input}` to the indicated risk tool. Discovery checks grants and enabled features. Project, resource, license and policy checks can still block a call. Get approval before live runs, publication, destructive changes or administration.

## Editor tasks

| Area | Supported path (example operation IDs) | Limits and handoffs |
| --- | --- | --- |
| Projects and navigation | Use `get_instance_context` to find projects. Manage projects, folders, tags and variables. | Use the UI for favorites and template setup. |
| Collaboration | Use `add_project_member` or `change_project_member_role` for one manually managed team viewer or editor. | `share_workflow` targets personal projects. `share_credential` also accepts teams. Sharing can notify users. Neither changes ownership. |
| Nodes and canvas | Use `search_nodes`, `get_node_types` and `validate_node_config`. `explore_node_resources` lists data tables. | `explore_external_node_resources` lists only Google Sheets documents and tabs or Slack channels. It requires `credential:connect`, project access including `dataTable:listProject`, and a usable credential. No general resource mapper or interactive canvas. |
| Workflows | Use `validate_workflow`, `create_workflow_from_code`, then `publish_workflow`. Read versions and dependencies, transfer or archive. | Save checks credentials and policy. `update_workflow_from_code` and JSON `update_workflow` require the current version ID and update time. Both save a draft. Settings can affect live runs. Publish the new version separately. |
| Runs and executions | `execute_workflow` runs a saved draft with pins or a published version without pins. Only drafts support partial runs. Poll `get_execution`, retry, stop or tag. Use `create_test_run` for tests. | Both modes can change external systems. A timeout does not stop the run. Without `execution:read`, expect only a receipt. Use the original trigger for production authentication. Use the UI for interactive forms, chat steps, live debugging and binary downloads. |
| Credentials and secrets | Check `list_credentials` and `get_credential_schema`. Use `create_credential_stub` or `connect_credential` to get an editor link. | A person must enter secrets and complete OAuth. `test_credential` supports only eligible stored project credentials with fixed HTTPS GET tests. `not_tested` is not success. No ownership transfer, external secret provider or resolver setup. |
| Data tables | Create tables, edit columns and upsert rows. `import_data_table_csv` appends to an existing table. Page through `export_data_table_csv`. | Inline CSV only: up to 500 rows, 100 user columns and 128 KiB per import or export page. No multipart upload or file download. |
| Knowledge | Use `create_knowledge_collection`, `import_knowledge_file` and `preview_knowledge_collection_transfer` before a move. | Import or replace one UTF-8 text, Markdown or CSV file up to 128 KiB. `export_knowledge_file` returns preview text, not the original binary. Check `truncated`. |
| Preferences and skills | Use `list_ai_preferences`, `create_ai_preference`, `get_skill` and `update_skill` with the current skill hash. | Enable the applicable extension. Skills also require the caller feature flag and MCP visibility. Synced skills are read-only. Use the UI for source connections and sync. |
| Agents | Use `discover_agent_assets`, `create_agent`, `create_agent_task`, `validate_agent` and `publish_agent`. Use `call_agent`, `list_agent_sessions`, `get_agent_session` and `delete_agent_session` for your own supported sessions. | `published` (default) and `draft_live` use real tools. Draft modes also require `agent:read`. `draft` requires safe testing. A person must review suspended calls. No channel setup, queue control or memory management. |
| Chat and assistant | Agent calls return a response and session information. | Use the UI for Chat Hub, assistant streams, reconnection, attachments and browser control. |
| Apps | Use `create_app`, `set_app_bindings` and `create_app_version`. Poll `get_app_build`. Check `get_app_publish_preview` before `publish_app`. | `preview_app` checks readiness and returns an editor link. Start the preview in the browser. Publishing bound resources requires additional permissions. |
| Custom MCP servers | Use `create_custom_mcp_server`, add workflow, agent, node or skill tools, then `publish_custom_mcp_server`. Restore saved versions. | `get_custom_mcp_server_tool` omits fixed values, node configuration and skill content. Manage instance MCP access, keys and redirects separately in settings. |
| Source control and promotions | Check `get_source_control_status`, then `push_source_control`. Inspect `get_promotion_changes`, promote a selection and use `apply_project_selection` or `continue_apply_project_selection`. | No pull, package file import or export, or provider credential setup. `get_promotion_reviews` reads reviews. A person must make review decisions. |
| Inbox and governance | Manage type policies and limits with `put_node_type_project_policy`, `put_credential_type_project_policy` and `put_project_execution_limit`. | No inbox, workflow review requests, comments, approvals or self-healing configuration. Use the UI for these tasks. |
| Users and instance settings | Inspect `get_users`, `get_all_roles` and `get_security_policy`. Update security and rate limits. List or uninstall community packages. | Use the UI for sign-in, invitations, MFA, identity provider changes, role definitions, service accounts, key rotation, billing, licenses and package installation or updates. |
| Operations | Use `generate_security_audit` or `test_log_streaming_destination`. In licensed queue mode, `get_worker_status` and `get_queue_health` require `workersView:manage` and `orchestration:read`. | Only responding workers appear. No pool changes, destination configuration or OpenTelemetry setup. `get_migration_report` and `get_migration_findings` are disabled because the [migration target](../../../../@n8n/api-types/src/schemas/breaking-changes.schema.ts) is null. |

## Analytics scope

Search `discover_operations` for `execution analytics metric dictionary`. The dictionaries include example queries, metric definitions, filters and limits. Compare two periods with `comparePrevious`. `delta` is the absolute change in the metric. `relativeChange` is the change divided by the previous value, or null if that value is zero. An incomplete agent period has no comparison.

| Operation | Data and limits |
| --- | --- |
| `get_insights_summary` | Requires `insights:read`. Use an optional project and a licensed date range. This is not a query of individual execution records. |
| `query_execution_trends` | Requires licensed Insights, `execution:list` and user access to read executions for the workflows. Compare counts, failure rates and p50/p95 latency by start time. Only retained records count. Limit: 31 days per period, 96 buckets, 900 workflows and 10,000 runs across both periods. Hourly data and both periods must fit the license. |
| `query_agent_execution_trends` | Requires `agent:read` for one agent. Compare errors, latency and tokens by creation time. Only the newest 250 matching top-level runs count. Check `partial` for each period and bucket. |
| `query_data_table` | Requires `dataTableRow:read` and project row read access. Filter and aggregate one table. The 5,000-match limit does not apply to a count without groups or time buckets. |
| `get_model_usage_summary`, `list_model_usage_calls` | Require model usage to be enabled and global `modelUsage:read`. These are instance reports, not project reports. Costs are estimates. A null cost means no price was available. |

## Public API routes

The [manifest](public-actions/manifest.ts) and [exclusion list](public-actions/__tests__/manifest.test.ts) account for public handlers, not editor features. The [adapter](public-actions/index.ts) checks route eligibility and uses the declared `params`, `query` and `body` schemas. An excluded handler can have a narrower [domain operation](instance.ts), such as `execute_workflow` or `test_credential`. There is no general HTTP proxy.

The [transport](transport.ts) limits results to 1 MiB. Request smaller pages for large reads. If a write returns a success receipt without the full result, check the resource. Do not repeat the write.
