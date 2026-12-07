import { nanoid } from 'nanoid';

/**
 * Workflow definition combining expressions, previous node data references,
 * multiple items, conditional branching (If), and branch merging (Merge).
 */
export function buildBranchMergeExpressionWorkflow(token: string): Record<string, unknown> {
	return {
		name: `Smoke Expressions Branch Merge (${token})`,
		active: false,
		nodes: [
			{
				id: 'manual-trigger',
				name: 'Manual Trigger',
				type: 'n8n-nodes-base.manualTrigger',
				typeVersion: 1,
				position: [0, 120],
				parameters: {},
			},
			{
				id: 'seed-items',
				name: 'Seed Items',
				type: 'n8n-nodes-base.code',
				typeVersion: 2,
				position: [220, 120],
				parameters: {
					mode: 'runOnceForAllItems',
					language: 'javaScript',
					jsCode: [
						'return [',
						`  { json: { id: 1, name: 'alpha', score: 90, token: '${token}' } },`,
						`  { json: { id: 2, name: 'beta', score: 40, token: '${token}' } },`,
						`  { json: { id: 3, name: 'gamma', score: 85, token: '${token}' } },`,
						'];',
					].join('\n'),
				},
			},
			{
				id: 'normalize',
				name: 'Normalize',
				type: 'n8n-nodes-base.set',
				typeVersion: 3.4,
				position: [440, 120],
				parameters: {
					assignments: {
						assignments: [
							{
								id: 'label',
								name: 'label',
								value: '={{ $json.name.toUpperCase() }}',
								type: 'string',
							},
							{
								id: 'score',
								name: 'score',
								value: '={{ $json.score }}',
								type: 'number',
							},
						],
					},
					options: {},
				},
			},
			{
				id: 'split-by-score',
				name: 'Split by Score',
				type: 'n8n-nodes-base.if',
				typeVersion: 2.2,
				position: [660, 120],
				parameters: {
					conditions: {
						options: {
							caseSensitive: true,
							leftValue: '',
							typeValidation: 'strict',
							version: 2,
						},
						conditions: [
							{
								id: 'score-check',
								leftValue: '={{ $json.score }}',
								rightValue: 50,
								operator: {
									type: 'number',
									operation: 'gte',
								},
							},
						],
						combinator: 'and',
					},
					options: {},
				},
			},
			{
				id: 'high-branch',
				name: 'High Branch',
				type: 'n8n-nodes-base.set',
				typeVersion: 3.4,
				position: [900, 20],
				parameters: {
					assignments: {
						assignments: [
							{
								id: 'summary',
								name: 'summary',
								value:
									"={{ $('Seed Items').item.json.name + ':high:' + $json.label + ':' + $('Seed Items').item.json.token }}",
								type: 'string',
							},
						],
					},
					options: {},
				},
			},
			{
				id: 'low-branch',
				name: 'Low Branch',
				type: 'n8n-nodes-base.set',
				typeVersion: 3.4,
				position: [900, 220],
				parameters: {
					assignments: {
						assignments: [
							{
								id: 'summary',
								name: 'summary',
								value:
									"={{ $('Seed Items').item.json.name + ':low:' + $json.label + ':' + $('Seed Items').item.json.token }}",
								type: 'string',
							},
						],
					},
					options: {},
				},
			},
			{
				id: 'combine-branches',
				name: 'Combine Branches',
				type: 'n8n-nodes-base.merge',
				typeVersion: 3.1,
				position: [1140, 120],
				parameters: {
					mode: 'append',
					numberInputs: 2,
				},
			},
		],
		connections: {
			'Manual Trigger': {
				main: [[{ node: 'Seed Items', type: 'main', index: 0 }]],
			},
			'Seed Items': {
				main: [[{ node: 'Normalize', type: 'main', index: 0 }]],
			},
			Normalize: {
				main: [[{ node: 'Split by Score', type: 'main', index: 0 }]],
			},
			'Split by Score': {
				main: [
					[{ node: 'High Branch', type: 'main', index: 0 }],
					[{ node: 'Low Branch', type: 'main', index: 0 }],
				],
			},
			'High Branch': {
				main: [[{ node: 'Combine Branches', type: 'main', index: 0 }]],
			},
			'Low Branch': {
				main: [[{ node: 'Combine Branches', type: 'main', index: 1 }]],
			},
		},
		settings: { executionOrder: 'v1' },
	};
}

/**
 * Controlled echo webhook workflow used as the local HTTP Request target when
 * `SMOKE_EXTERNAL_URL` is not configured. Echoes whether the expected credential
 * header matched.
 */
export function buildHeaderEchoWebhookWorkflow(options: {
	token: string;
	webhookPath: string;
	headerName: string;
	expectedHeaderValue: string;
}): Record<string, unknown> {
	const headerKey = options.headerName.toLowerCase();
	return {
		name: `Smoke Header Echo Webhook (${options.token})`,
		active: false,
		nodes: [
			{
				id: 'echo-webhook',
				name: 'Webhook',
				type: 'n8n-nodes-base.webhook',
				typeVersion: 2,
				position: [0, 0],
				webhookId: nanoid(12),
				parameters: {
					httpMethod: 'GET',
					path: options.webhookPath,
					responseMode: 'lastNode',
					responseData: 'firstEntryJson',
					options: {},
				},
			},
			{
				id: 'echo-response',
				name: 'Echo Headers',
				type: 'n8n-nodes-base.set',
				typeVersion: 3.4,
				position: [240, 0],
				parameters: {
					assignments: {
						assignments: [
							{
								id: 'authenticated',
								name: 'authenticated',
								value: `={{ $json.headers['${headerKey}'] === '${options.expectedHeaderValue}' }}`,
								type: 'boolean',
							},
							{
								id: 'marker',
								name: 'marker',
								value: options.token,
								type: 'string',
							},
						],
					},
					options: {},
				},
			},
		],
		connections: {
			Webhook: {
				main: [[{ node: 'Echo Headers', type: 'main', index: 0 }]],
			},
		},
		settings: { executionOrder: 'v1' },
	};
}

/**
 * Workflow that executes an HTTP Request node authenticated with a Header Auth credential.
 */
export function buildAuthenticatedHttpRequestWorkflow(options: {
	token: string;
	targetUrl: string;
	credentialId: string;
	credentialName: string;
}): Record<string, unknown> {
	return {
		name: `Smoke Credential HTTP Request (${options.token})`,
		active: false,
		nodes: [
			{
				id: 'manual-trigger',
				name: 'Manual Trigger',
				type: 'n8n-nodes-base.manualTrigger',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			},
			{
				id: 'http-request',
				name: 'HTTP Request',
				type: 'n8n-nodes-base.httpRequest',
				typeVersion: 4.2,
				position: [260, 0],
				parameters: {
					method: 'GET',
					url: options.targetUrl,
					authentication: 'genericCredentialType',
					genericAuthType: 'httpHeaderAuth',
					options: {},
				},
				credentials: {
					httpHeaderAuth: {
						id: options.credentialId,
						name: options.credentialName,
					},
				},
			},
		],
		connections: {
			'Manual Trigger': {
				main: [[{ node: 'HTTP Request', type: 'main', index: 0 }]],
			},
		},
		settings: { executionOrder: 'v1' },
	};
}

/** Production POST webhook workflow that processes an incoming JSON payload. */
export function buildProductionWebhookWorkflow(options: {
	token: string;
	webhookPath: string;
}): Record<string, unknown> {
	return {
		name: `Smoke Production Webhook (${options.token})`,
		active: false,
		nodes: [
			{
				id: 'prod-webhook',
				name: 'Webhook',
				type: 'n8n-nodes-base.webhook',
				typeVersion: 2,
				position: [0, 0],
				webhookId: nanoid(12),
				parameters: {
					httpMethod: 'POST',
					path: options.webhookPath,
					responseMode: 'lastNode',
					responseData: 'firstEntryJson',
					options: {},
				},
			},
			{
				id: 'process-payload',
				name: 'Process Payload',
				type: 'n8n-nodes-base.set',
				typeVersion: 3.4,
				position: [260, 0],
				parameters: {
					assignments: {
						assignments: [
							{
								id: 'received',
								name: 'received',
								value: "={{ 'processed:' + $json.body.message }}",
								type: 'string',
							},
							{
								id: 'echoToken',
								name: 'echoToken',
								value: '={{ $json.body.token }}',
								type: 'string',
							},
						],
					},
					options: {},
				},
			},
		],
		connections: {
			Webhook: {
				main: [[{ node: 'Process Payload', type: 'main', index: 0 }]],
			},
		},
		settings: { executionOrder: 'v1' },
	};
}

/** Short-interval Schedule Trigger workflow that records an execution every 2 seconds. */
export function buildScheduledWorkflow(token: string): Record<string, unknown> {
	return {
		name: `Smoke Scheduled Workflow (${token})`,
		active: false,
		nodes: [
			{
				id: 'schedule-trigger',
				name: 'Schedule Trigger',
				type: 'n8n-nodes-base.scheduleTrigger',
				typeVersion: 1.2,
				position: [0, 0],
				parameters: {
					rule: {
						interval: [
							{
								field: 'seconds',
								secondsInterval: 2,
							},
						],
					},
				},
			},
			{
				id: 'mark-scheduled',
				name: 'Mark Scheduled Run',
				type: 'n8n-nodes-base.set',
				typeVersion: 3.4,
				position: [260, 0],
				parameters: {
					assignments: {
						assignments: [
							{
								id: 'source',
								name: 'source',
								value: 'schedule',
								type: 'string',
							},
							{
								id: 'token',
								name: 'token',
								value: token,
								type: 'string',
							},
						],
					},
					options: {},
				},
			},
		],
		connections: {
			'Schedule Trigger': {
				main: [[{ node: 'Mark Scheduled Run', type: 'main', index: 0 }]],
			},
		},
		settings: { executionOrder: 'v1' },
	};
}

/** Workflow with an intentional Stop and Error node that can be disabled to recover. */
export function buildIntentionalFailureWorkflow(options: {
	token: string;
	errorMessage: string;
}): Record<string, unknown> {
	return {
		name: `Smoke Failure History (${options.token})`,
		active: false,
		nodes: [
			{
				id: 'manual-trigger',
				name: 'Manual Trigger',
				type: 'n8n-nodes-base.manualTrigger',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			},
			{
				id: 'intentional-error',
				name: 'Intentional Failure',
				type: 'n8n-nodes-base.stopAndError',
				typeVersion: 1,
				position: [260, 0],
				parameters: {
					errorType: 'errorMessage',
					errorMessage: options.errorMessage,
				},
			},
		],
		connections: {
			'Manual Trigger': {
				main: [[{ node: 'Intentional Failure', type: 'main', index: 0 }]],
			},
		},
		settings: { executionOrder: 'v1' },
	};
}

/** Workflow whose failing step routes errors via `continueErrorOutput` to a recovery node. */
export function buildErrorRecoveryBranchWorkflow(options: {
	token: string;
	errorMessage: string;
}): Record<string, unknown> {
	return {
		name: `Smoke Error Recovery Branch (${options.token})`,
		active: false,
		nodes: [
			{
				id: 'manual-trigger',
				name: 'Manual Trigger',
				type: 'n8n-nodes-base.manualTrigger',
				typeVersion: 1,
				position: [0, 80],
				parameters: {},
			},
			{
				id: 'failing-step',
				name: 'Failing Step',
				type: 'n8n-nodes-base.code',
				typeVersion: 2,
				position: [260, 80],
				onError: 'continueErrorOutput',
				parameters: {
					mode: 'runOnceForAllItems',
					language: 'javaScript',
					jsCode: `throw new Error('${options.errorMessage}');`,
				},
			},
			{
				id: 'happy-path',
				name: 'Happy Path',
				type: 'n8n-nodes-base.set',
				typeVersion: 3.4,
				position: [520, 0],
				parameters: {
					assignments: {
						assignments: [
							{
								id: 'branch',
								name: 'branch',
								value: 'happy',
								type: 'string',
							},
						],
					},
					options: {},
				},
			},
			{
				id: 'error-recovery',
				name: 'Error Recovery',
				type: 'n8n-nodes-base.set',
				typeVersion: 3.4,
				position: [520, 180],
				parameters: {
					assignments: {
						assignments: [
							{
								id: 'recovered',
								name: 'recovered',
								value: true,
								type: 'boolean',
							},
							{
								id: 'token',
								name: 'token',
								value: options.token,
								type: 'string',
							},
							{
								id: 'capturedError',
								name: 'capturedError',
								value: '={{ $json.error }}',
								type: 'string',
							},
						],
					},
					options: {},
				},
			},
		],
		connections: {
			'Manual Trigger': {
				main: [[{ node: 'Failing Step', type: 'main', index: 0 }]],
			},
			'Failing Step': {
				main: [
					[{ node: 'Happy Path', type: 'main', index: 0 }],
					[{ node: 'Error Recovery', type: 'main', index: 0 }],
				],
			},
		},
		settings: { executionOrder: 'v1' },
	};
}

/** Workflow seeded before container restart and verified after restart. */
export function buildRestartPersistenceWorkflow(options: {
	name: string;
	marker: string;
}): Record<string, unknown> {
	return {
		name: options.name,
		active: false,
		nodes: [
			{
				id: 'manual-trigger',
				name: 'Manual Trigger',
				type: 'n8n-nodes-base.manualTrigger',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			},
			{
				id: 'persist-marker',
				name: 'Persist Marker',
				type: 'n8n-nodes-base.set',
				typeVersion: 3.4,
				position: [260, 0],
				parameters: {
					assignments: {
						assignments: [
							{
								id: 'marker',
								name: 'marker',
								value: options.marker,
								type: 'string',
							},
							{
								id: 'persisted',
								name: 'persisted',
								value: 'survived-restart',
								type: 'string',
							},
						],
					},
					options: {},
				},
			},
		],
		connections: {
			'Manual Trigger': {
				main: [[{ node: 'Persist Marker', type: 'main', index: 0 }]],
			},
		},
		settings: { executionOrder: 'v1' },
	};
}
