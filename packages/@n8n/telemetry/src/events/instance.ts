import { z } from 'zod/v4';

import { defineTelemetryEvents } from '../define';

export const INSTANCE_TELEMETRY = defineTelemetryEvents({
	INSTANCE_STARTED: {
		name: 'Instance started',
		description:
			'Instance finished booting, reported once per main process start with a snapshot of its configuration.',
		properties: z.object({
			version_cli: z.string(),
			db_type: z.enum(['sqlite', 'postgresdb']),
			db_version: z
				.string()
				.nullable()
				.describe(
					'Postgres server version, or SQLite library version. Null when it could not be determined, which for `postgresdb` means the query failed rather than that the instance runs SQLite.',
				),
			n8n_version_notifications_enabled: z.boolean(),
			db_vendor: z
				.enum(['aurora', 'rds', 'azure', 'cloud-sql', 'other'])
				.optional()
				.describe(
					'Managed Postgres service n8n runs on. `other` covers self-managed and unrecognized providers. Absent on SQLite',
				),
			redis_vendor: z
				.enum(['elasticache', 'azure-cache', 'other'])
				.optional()
				.describe(
					'Managed Redis service n8n uses. `other` covers self-managed and unrecognized providers. Absent outside queue mode',
				),
			n8n_disable_production_main_process: z.boolean(),
			system_info: z.object({
				os: z.object({
					type: z.string(),
					version: z.string(),
				}),
				memory: z.number().describe('Total system memory in KiB'),
				cpus: z.object({
					count: z.number(),
					model: z.string(),
					speed: z.number().describe('Clock speed in MHz'),
				}),
				is_docker: z.boolean(),
				runtime: z
					.enum([
						'kubernetes',
						'ecs',
						'cloud-run',
						'azure-container-apps',
						'azure-app-service',
						'docker',
						'other',
					])
					.optional()
					.describe('Platform n8n runs on, read from well-known platform variables'),
				memory_limit: z
					.number()
					.nullable()
					.describe('Memory limit n8n was given in KiB. Null when it has none'),
				cpu_limit: z
					.number()
					.nullable()
					.describe('CPU quota n8n was given, in CPUs, for example 0.5. Null when it has none'),
				cpu_limit_source: z
					.enum(['cgroup_v2', 'cgroup_v1', 'unreadable'])
					.describe(
						'Where cpu_limit was read from. Unreadable means n8n could not read it, so a null cpu_limit is unknown, not "no limit"',
					),
				cpu_weight: z
					.number()
					.nullable()
					.describe(
						'Raw cgroup CPU weight (cgroup v2 cpu.weight) or shares (cgroup v1 cpu.shares). Kubernetes derives it from the CPU request. Null when unreadable',
					),
				kubernetes_provider: z
					.enum(['aws', 'azure', 'gcp', 'other'])
					.optional()
					.describe(
						'Cloud the node runs on, read from vendor tags in the kernel release. `other` also covers node images that do not name their cloud. Only for `kubernetes`',
					),
			}),
			execution_variables: z.object({
				executions_mode: z.enum(['regular', 'queue']),
				executions_timeout: z.number().describe('Seconds, -1 for unlimited'),
				executions_timeout_max: z.number().describe('Seconds'),
				executions_data_save_on_error: z.enum(['all', 'none']),
				executions_data_save_on_success: z.enum(['all', 'none']),
				executions_data_save_on_progress: z.boolean(),
				executions_data_save_manual_executions: z.boolean(),
				executions_data_prune: z.boolean(),
				executions_data_max_age: z.number().describe('Hours'),
			}),
			workflow_history: z.object({
				compaction_optimizing_time_window_hours: z.number(),
				compaction_trimming_time_window_days: z.number(),
			}),
			n8n_deployment_type: z.string(),
			n8n_deployment_artifact: z
				.string()
				.optional()
				.describe(
					'Official artifact that installed n8n, as `<artifact>[/<version>]`, e.g. `helm-chart/1.14.0`',
				),
			n8n_binary_data_mode: z.enum(['default', 'filesystem', 's3', 'azure', 'database']),
			smtp_set_up: z.boolean(),
			ldap_allowed: z.boolean(),
			saml_enabled: z.boolean(),
			public_api_disabled: z
				.boolean()
				.describe('The operator switched the Public API off with N8N_PUBLIC_API_DISABLED'),
			public_api_swagger_ui_disabled: z
				.boolean()
				.describe(
					'The operator switched the Swagger UI of the Public API off with N8N_PUBLIC_API_SWAGGERUI_DISABLED',
				),
			license_plan_name: z.string(),
			license_tenant_id: z.number(),
			binary_data_s3: z
				.boolean()
				.describe('S3 binary data is selected, available and licensed, all three'),
			multi_main_setup_enabled: z.boolean(),
			worker_pools_enabled: z
				.boolean()
				.describe(
					'The operator switched worker pools on with N8N_WORKER_POOLS_ENABLED. Pools also need a license, which is in the license features',
				),
			workflow_engine: z
				.object({
					engine_v2_enabled: z
						.boolean()
						.describe('The engine-v2 module is active, so workflows can run on engine v2'),
					new_workflow_engine: z
						.enum(['v1', 'v2'])
						.describe(
							'Engine a new workflow gets when its creator does not choose one. v2 only when engine_v2_enabled and N8N_ENGINE_DEFAULT_TYPE is v2',
						),
					engine_v2_mode: z
						.enum(['in-process', 'remote'])
						.optional()
						.describe(
							'Where the engine v2 data plane runs (N8N_ENGINE_MODE). Absent when engine_v2_enabled is false',
						),
				})
				.describe('Workflow engine setup. Workflow counts by engine are on the pulse event'),
			code_tasks_backend: z
				.enum(['task-runners', 'sandbox'])
				.describe(
					'Backend that runs Code node tasks (N8N_CODE_TASKS_BACKEND). The task runners mode applies only to task-runners',
				),
			instance_ai: z
				.object({
					sandbox_enabled: z.boolean(),
					sandbox_provider: z.string(),
					search_brave_set: z.boolean(),
					search_searxng_set: z.boolean(),
					model_env_set: z
						.boolean()
						.describe(
							'Model connection env vars are set (API key or base URL). UI-credential model state is on the "AI Assistant setup completed" and "User viewed AI Assistant setup page" events instead',
						),
					model_id: z
						.string()
						.describe(
							"Configured model identifier incl. provider, e.g. 'anthropic/claude-sonnet-4'",
						),
				})
				.describe(
					'Which model, sandbox and search providers are configured via env vars, never key values',
				),
			metrics: z.object({
				metrics_enabled: z.boolean(),
				metrics_category_default: z.boolean(),
				metrics_category_routes: z.boolean(),
				metrics_category_cache: z.boolean(),
				metrics_category_logs: z.boolean(),
				metrics_category_queue: z.boolean(),
				metrics_category_execution_data: z.boolean(),
				metrics_category_webhooks: z.boolean(),
				metrics_category_forms: z.boolean(),
				metrics_category_workflow_info: z.boolean(),
			}),
			earliest_workflow_created: z
				// `unknown` because this is emitted as a Date, which zod cannot represent in
				// JSON Schema. It reaches the warehouse as an ISO timestamp via JSON.stringify.
				.unknown()
				.describe('Date of the oldest workflow, absent when the instance has none'),
			license_consumer_id: z
				.string()
				.optional()
				.describe(
					'License server consumer ID of the stored license, absent without a license or with an ephemeral one. Changes when the instance activates again',
				),
			otel: z.object({
				enabled: z.boolean(),
				include_node_spans: z.boolean(),
			}),
			settings_managed_by_env_vars: z.object({
				owner_managed_by_env: z.boolean(),
				sso_managed_by_env: z.boolean(),
				security_policy_managed_by_env: z.boolean(),
				log_streaming_managed_by_env: z.boolean(),
				mcp_managed_by_env: z.boolean(),
				community_packages_managed_by_env: z.boolean(),
			}),
		}),
	},
});
