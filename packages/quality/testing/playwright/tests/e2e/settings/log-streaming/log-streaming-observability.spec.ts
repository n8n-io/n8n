/**
 * E2E tests for log streaming to VictoriaLogs via syslog.
 *
 * These tests verify that n8n log streaming events are correctly
 * sent to VictoriaLogs and can be queried using LogsQL.
 *
 * Prerequisites:
 * - Log streaming feature enabled (enterprise license)
 * - The observability capability starts VictoriaLogs
 */

import { test, expect } from '../../../../fixtures/base';

// Worker-scoped fixtures must be at top level
test.use({ capability: 'observability' });

test.describe(
	'Log Streaming to VictoriaLogs @licensed',
	{
		annotation: [{ type: 'owner', description: 'Lifecycle & Governance' }],
	},
	() => {
		test.beforeEach(async ({ n8n }) => {
			// Enable log streaming feature for the test
			await n8n.api.enableFeature('logStreaming');
		});

		test('should configure syslog destination and send test message', async ({ api, services }) => {
			const obs = services.observability;

			// Configure syslog destination pointing to VictoriaLogs
			// syslog contains: host, port, protocol, facility, appName
			const destination = await api.createSyslogDestination({
				host: obs.syslog.host,
				port: obs.syslog.port,
				protocol: obs.syslog.protocol,
				facility: obs.syslog.facility,
				app_name: obs.syslog.appName,
				label: 'VictoriaLogs Test Destination',
			});

			expect(destination.id).toBeDefined();
			console.log(`Created syslog destination with ID: ${destination.id}`);

			// Send test message to the destination
			const testResult = await api.testLogStreamingDestination(destination.id);
			expect(testResult).toBe(true);

			// Wait for the test message to appear in VictoriaLogs
			// Use wildcard - LogsQL interprets dots as word separators
			const logEntry = await obs.logs.waitForLog('*destination.test*', {
				timeoutMs: 30000,
				start: '-1m',
			});

			expect(logEntry).toBeTruthy();

			// Clean up - delete the destination
			await api.deleteLogStreamingDestination(destination.id);
		});

		test('should query metrics from VictoriaMetrics @engine:v2', async ({ api, services }) => {
			const obs = services.observability;

			// Import and activate a webhook workflow to generate metrics
			const { webhookPath, workflowId } = await api.workflows.importWorkflowFromFile(
				'simple-webhook-test.json',
			);

			// Trigger the workflow via webhook to generate metrics
			const webhookResponse = await api.webhooks.trigger(`/webhook/${webhookPath}`, {
				method: 'POST',
				data: { test: 'metrics' },
			});
			expect(webhookResponse.ok()).toBe(true);

			// Wait for workflow execution to complete
			const execution = await api.workflows.waitForExecution(workflowId, 10000);
			expect(execution.status).toBe('success');

			// Wait for metrics to be scraped (VictoriaMetrics scrapes every 5s)
			// Query for n8n version info metric (always present)
			const versionMetric = await obs.metrics.waitForMetric('n8n_version_info', {
				timeoutMs: 30000,
				// By default, VictoriaMetrics hides samples of the last 30 s
				latencyOffset: '1s',
			});

			expect(versionMetric).toBeTruthy();
			console.log('n8n version metric:', versionMetric?.labels);
		});
	},
);
