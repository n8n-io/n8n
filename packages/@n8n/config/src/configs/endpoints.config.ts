import { z } from 'zod';

import { Config, Env, Nested } from '../decorators';
import { positiveIntSchema } from '../schemas';

@Config
export class PrometheusMetricsConfig {
	/** Whether to enable the `/metrics` endpoint to expose Prometheus metrics. */
	@Env('N8N_METRICS')
	enable: boolean = false;

	/** Prefix for Prometheus metric names. */
	@Env('N8N_METRICS_PREFIX')
	prefix: string = 'n8n_';

	/** Whether to expose system and Node.js metrics. See: https://www.npmjs.com/package/prom-client */
	@Env('N8N_METRICS_INCLUDE_DEFAULT_METRICS')
	includeDefaultMetrics: boolean = true;

	/** Whether to include a label for workflow ID on workflow metrics. */
	@Env('N8N_METRICS_INCLUDE_WORKFLOW_ID_LABEL')
	includeWorkflowIdLabel: boolean = false;

	/** Whether to include a label for node type on node metrics. */
	@Env('N8N_METRICS_INCLUDE_NODE_TYPE_LABEL')
	includeNodeTypeLabel: boolean = false;

	/** Whether to include a label for credential type on credential metrics. */
	@Env('N8N_METRICS_INCLUDE_CREDENTIAL_TYPE_LABEL')
	includeCredentialTypeLabel: boolean = false;

	/** Whether to expose metrics for API endpoints. See: https://www.npmjs.com/package/express-prom-bundle */
	@Env('N8N_METRICS_INCLUDE_API_ENDPOINTS')
	includeApiEndpoints: boolean = false;

	/** Whether to include a label for the path of API endpoint calls. */
	@Env('N8N_METRICS_INCLUDE_API_PATH_LABEL')
	includeApiPathLabel: boolean = false;

	/** Whether to include a label for the HTTP method of API endpoint calls. */
	@Env('N8N_METRICS_INCLUDE_API_METHOD_LABEL')
	includeApiMethodLabel: boolean = false;

	/** Whether to include a label for the status code of API endpoint calls. */
	@Env('N8N_METRICS_INCLUDE_API_STATUS_CODE_LABEL')
	includeApiStatusCodeLabel: boolean = false;

	/** Whether to include metrics for cache hits and misses. */
	@Env('N8N_METRICS_INCLUDE_CACHE_METRICS')
	includeCacheMetrics: boolean = false;

	/** Whether to include metrics derived from n8n's internal events */
	@Env('N8N_METRICS_INCLUDE_MESSAGE_EVENT_BUS_METRICS')
	includeMessageEventBusMetrics: boolean = false;

	/** Whether to include metrics for jobs in scaling mode. Not supported in multi-main setup. */
	@Env('N8N_METRICS_INCLUDE_QUEUE_METRICS')
	includeQueueMetrics: boolean = false;

	/** How often (in seconds) to update queue metrics. */
	@Env('N8N_METRICS_QUEUE_METRICS_INTERVAL')
	queueMetricsInterval: number = 20;

	/** Whether to include Durable Scheduler metrics (queue depth, scheduling lag, dispatches, retries, dead-letters). */
	@Env('N8N_METRICS_INCLUDE_SCHEDULER_METRICS')
	includeSchedulerMetrics: boolean = false;

	/** How often (in seconds) the scheduler gauge queries are refreshed (cache TTL). */
	@Env('N8N_METRICS_SCHEDULER_INTERVAL')
	schedulerMetricsInterval: number = 20;

	/** Whether to include poll-trigger metrics (poll duration, errors, overlapping ticks, cursor commits). */
	@Env('N8N_METRICS_INCLUDE_POLL_TRIGGER_METRICS')
	includePollTriggerMetrics: boolean = false;

	/** Whether to include system task metrics (run duration, skips, in-flight runs, last success, scheduling failures). */
	@Env('N8N_METRICS_INCLUDE_SYSTEM_TASK_METRICS')
	includeSystemTaskMetrics: boolean = false;

	/** How often (in seconds) to update active workflow metric */
	@Env('N8N_METRICS_ACTIVE_WORKFLOW_METRIC_INTERVAL')
	activeWorkflowCountInterval: number = 60;

	/** Whether to include a label for workflow name on workflow metrics. */
	@Env('N8N_METRICS_INCLUDE_WORKFLOW_NAME_LABEL')
	includeWorkflowNameLabel: boolean = false;

	/** Whether to include a histogram metric for workflow execution duration. */
	@Env('N8N_METRICS_INCLUDE_WORKFLOW_EXECUTION_DURATION')
	includeWorkflowExecutionDuration: boolean = true;

	/** Whether to include workflow execution statistics as metrics. */
	@Env('N8N_METRICS_INCLUDE_WORKFLOW_STATISTICS')
	includeWorkflowStatistics: boolean = false;

	/** How often (in seconds) to update workflow statistics metrics. */
	@Env('N8N_METRICS_WORKFLOW_STATISTICS_INTERVAL')
	workflowStatisticsInterval: number = 300;

	/** Whether to include metrics for execution data reads and writes. */
	@Env('N8N_METRICS_INCLUDE_EXECUTION_DATA_METRICS')
	includeExecutionDataMetrics: boolean = false;

	/** Whether to include metrics for SSRF protection checks. */
	@Env('N8N_METRICS_INCLUDE_SSRF_METRICS')
	includeSsrfMetrics: boolean = false;

	/** Whether to include metrics for decryption and key-lookup latency. */
	@Env('N8N_METRICS_INCLUDE_ENCRYPTION_METRICS')
	includeEncryptionMetrics: boolean = false;

	/** Whether to include metrics for the DNS cache (currently only used by SSRF protection). */
	@Env('N8N_METRICS_INCLUDE_DNS_CACHE_METRICS')
	includeDnsCacheMetrics: boolean = false;

	/** Whether to include a duration histogram metric for webhook requests. */
	@Env('N8N_METRICS_INCLUDE_WEBHOOK_METRICS')
	includeWebhookMetrics: boolean = false;

	/** Whether to include a duration histogram metric for form submissions. */
	@Env('N8N_METRICS_INCLUDE_FORM_METRICS')
	includeFormMetrics: boolean = false;

	/** Whether to include a gauge mapping workflow IDs to their human-readable names. */
	@Env('N8N_METRICS_INCLUDE_WORKFLOW_INFO')
	includeWorkflowInfoMetrics: boolean = false;

	/** How often (in seconds) to refresh the workflow info metric cache. */
	@Env('N8N_METRICS_WORKFLOW_INFO_METRIC_INTERVAL')
	workflowInfoMetricInterval: number = 60;

	/** Whether to include database pool metrics for usage, acquisition, connection state, and recovery. */
	@Env('N8N_METRICS_INCLUDE_DB_POOL_METRICS')
	includeDbPoolMetrics: boolean = false;

	/** Whether to include metrics for the workflow publication service (main instances only). */
	@Env('N8N_METRICS_INCLUDE_WORKFLOW_PUBLICATION_METRICS')
	includeWorkflowPublicationMetrics: boolean = false;

	/** Whether to include MCP workflow-builder post-save failure metrics. */
	@Env('N8N_METRICS_INCLUDE_MCP_POST_SAVE_METRICS')
	includeMcpPostSaveMetrics: boolean = false;

	/**
	 * Whether to include metrics for agent runs, including the n8n Assistant. The metrics cover
	 * run counts by status, run duration, tool calls, tokens, estimated cost, and runs in progress.
	 */
	@Env('N8N_METRICS_INCLUDE_AGENT_METRICS')
	includeAgentMetrics: boolean = false;

	/** How often (in seconds) to refresh the cached workflow publication outbox gauges. */
	@Env('N8N_METRICS_WORKFLOW_PUBLICATION_METRIC_INTERVAL')
	workflowPublicationMetricInterval: number = 60;

	/**
	 * Whether to include metrics for the `execution-ledger` module: runs waiting to be
	 * counted, the time of the last successful count, and failures for each counting step.
	 * Only main instances report them, and only when you enable the module.
	 */
	@Env('N8N_METRICS_INCLUDE_EXECUTION_LEDGER_METRICS')
	includeExecutionLedgerMetrics: boolean = false;

	/**
	 * Whether to include metrics for the `execution-limits` module: how long n8n takes to
	 * refresh the execution counts it compares with your limits, the time of the last
	 * successful refresh, and how often a refresh fails. Main and webhook instances report
	 * them, and only when execution limits are licensed.
	 */
	@Env('N8N_METRICS_INCLUDE_EXECUTION_LIMITS_METRICS')
	includeExecutionLimitsMetrics: boolean = false;
}

@Config
export class EndpointsConfig {
	/** Maximum request payload size in MiB for the API. */
	@Env('N8N_PAYLOAD_SIZE_MAX')
	payloadSizeMax: number = 16;

	/** Maximum size in MiB for a single file in multipart/form-data webhook payloads. */
	@Env('N8N_FORMDATA_FILE_SIZE_MAX')
	formDataFileSizeMax: number = 200;

	@Nested
	metrics: PrometheusMetricsConfig;

	/** Path segment for REST API endpoints. */
	@Env('N8N_ENDPOINT_REST')
	rest: string = 'rest';

	/** Path segment for form endpoints. */
	@Env('N8N_ENDPOINT_FORM')
	form: string = 'form';

	/** Path segment for test form endpoints. */
	@Env('N8N_ENDPOINT_FORM_TEST')
	formTest: string = 'form-test';

	/** Path segment for waiting form endpoints. */
	@Env('N8N_ENDPOINT_FORM_WAIT')
	formWaiting: string = 'form-waiting';

	/**
	 * Path segment for webhook endpoints. Don't use the same value as another
	 * endpoint path, such as the public API path, or a value that starts with it.
	 * Letter case doesn't matter. If the paths overlap, n8n logs a warning at
	 * startup and requests to one of the paths fail with a 404.
	 */
	@Env('N8N_ENDPOINT_WEBHOOK')
	webhook: string = 'webhook';

	/** Path segment for test webhook endpoints. */
	@Env('N8N_ENDPOINT_WEBHOOK_TEST')
	webhookTest: string = 'webhook-test';

	/** Path segment for waiting webhook endpoints. */
	@Env('N8N_ENDPOINT_WEBHOOK_WAIT')
	webhookWaiting: string = 'webhook-waiting';

	/** Path segment for agent webhook channel endpoints. */
	@Env('N8N_ENDPOINT_AGENT_WEBHOOK')
	agentWebhook: string = 'agent-webhook';

	/** Path segment for MCP endpoints. */
	@Env('N8N_ENDPOINT_MCP')
	mcp: string = 'mcp';

	/** Path segment for test MCP endpoints. */
	@Env('N8N_ENDPOINT_MCP_TEST')
	mcpTest: string = 'mcp-test';

	/** Whether to enable workflow builder tools in the MCP server. */
	@Env('N8N_MCP_BUILDER_ENABLED')
	mcpBuilderEnabled: boolean = true;

	/**
	 * Whether MCP clients can show an interactive workflow preview when they
	 * build a workflow through the MCP server. Set to false to return the
	 * workflow without the preview.
	 */
	@Env('N8N_MCP_APPS_ENABLED')
	mcpAppsEnabled: boolean = true;

	/** Maximum number of OAuth clients that can be registered for MCP. */
	@Env('N8N_MCP_MAX_REGISTERED_CLIENTS')
	mcpMaxRegisteredClients: number = 5000;

	/** Whether to disable n8n's UI (frontend). */
	@Env('N8N_DISABLE_UI')
	disableUi: boolean = false;

	/** Whether to disable production webhooks on the main process, when using webhook-specific processes. */
	@Env('N8N_DISABLE_PRODUCTION_MAIN_PROCESS')
	disableProductionWebhooksOnMainProcess: boolean = false;

	/** Colon-separated list of path segments that should not serve the UI (for example, health or webhook-only routes). */
	@Env('N8N_ADDITIONAL_NON_UI_ROUTES')
	additionalNonUIRoutes: string = '';

	/** Path for the health check endpoint. */
	@Env(
		'N8N_ENDPOINT_HEALTH',
		z.string().transform((val) => (val.startsWith('/') ? val : `/${val}`)),
	)
	health: string = '/healthz';

	/** Milliseconds the editor waits for a health check response before showing offline status. */
	@Env('N8N_FRONTEND_HEALTH_CHECK_TIMEOUT_MS', positiveIntSchema.max(2_147_483_647))
	frontendHealthCheckTimeoutMs: number = 5000;
}

/**
 * Finds endpoint paths where one value is equal to, or a path-segment prefix
 * of, another. For example, `api` overlaps `api` and `prefix` overlaps
 * `prefix/test`, but `webhook` does not overlap `webhook-test`.
 *
 * The webhook, form and MCP routes use greedy `*path` patterns and Express
 * dispatches in registration order. On an overlap, one route takes the
 * requests of the other and answers them with a 404.
 *
 * @returns One line for each overlapping pair. Empty when nothing overlaps.
 */
export function findEndpointPathConflicts(
	endpoints: EndpointsConfig,
	publicApiPath: string,
): string[] {
	const routes = [
		{ envVar: 'N8N_ENDPOINT_REST', value: endpoints.rest },
		{ envVar: 'N8N_PUBLIC_API_ENDPOINT', value: publicApiPath },
		{ envVar: 'N8N_ENDPOINT_AGENT_WEBHOOK', value: endpoints.agentWebhook },
		{ envVar: 'N8N_ENDPOINT_FORM', value: endpoints.form },
		{ envVar: 'N8N_ENDPOINT_WEBHOOK', value: endpoints.webhook },
		{ envVar: 'N8N_ENDPOINT_FORM_WAIT', value: endpoints.formWaiting },
		{ envVar: 'N8N_ENDPOINT_WEBHOOK_WAIT', value: endpoints.webhookWaiting },
		{ envVar: 'N8N_ENDPOINT_MCP', value: endpoints.mcp },
		{ envVar: 'N8N_ENDPOINT_FORM_TEST', value: endpoints.formTest },
		{ envVar: 'N8N_ENDPOINT_WEBHOOK_TEST', value: endpoints.webhookTest },
		{ envVar: 'N8N_ENDPOINT_MCP_TEST', value: endpoints.mcpTest },
	];

	// Express matches routes case-insensitively, so `API` also overlaps `api`.
	const isSegmentPrefixOrEqual = (a: string, b: string): boolean => {
		const lowerA = a.toLowerCase();
		const lowerB = b.toLowerCase();
		return lowerA === lowerB || lowerB.startsWith(`${lowerA}/`);
	};

	const conflicts: string[] = [];
	for (let i = 0; i < routes.length; i++) {
		for (let j = i + 1; j < routes.length; j++) {
			const a = routes[i];
			const b = routes[j];
			if (isSegmentPrefixOrEqual(a.value, b.value) || isSegmentPrefixOrEqual(b.value, a.value)) {
				conflicts.push(`${a.envVar}="${a.value}" overlaps ${b.envVar}="${b.value}"`);
			}
		}
	}

	return conflicts;
}
