/**
 * Deterministic end-to-end token efficiency benchmark for @n8n/workflow-sdk.
 *
 * Measures:
 * 1. Canonical agent-built workflow suite (8 workflows covering all core patterns)
 * 2. Real-world corpus (16 committed fixtures + 100 published templates)
 * 3. SDK reference, best-practices, MCP instructions, and Instance AI skill sizes
 * 4. Simulated end-to-end multi-turn build token budget (Instance MCP + Instance AI)
 *
 * Zero LLM calls — 100% deterministic.
 *
 * Usage:
 *   pnpm bench:efficiency
 *   pnpm bench:efficiency --save-baseline /tmp/baseline.json
 *   pnpm bench:efficiency --baseline /tmp/baseline.json
 *   pnpm bench:efficiency --json
 */
import AdmZip from 'adm-zip';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

import {
	buildImports,
	generateWorkflowCode,
	parseWorkflowCodeToBuilder,
	type WorkflowJSON,
} from '../dist/index.js';
import { bestPracticesRegistry, WorkflowTechnique } from '../dist/prompts/best-practices/index.js';
import {
	ADDITIONAL_FUNCTIONS,
	EXPRESSION_REFERENCE,
	GROUPING_GUIDANCE,
	NODE_GROUPS_REFERENCE,
	SDK_LANGUAGE_REFERENCE,
	WORKFLOW_PATTERNS_DETAILED,
	WORKFLOW_RULES,
	WORKFLOW_SDK_PATTERNS,
} from '../dist/prompts/sdk-reference/index.js';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../../../..');
const PKG_ROOT = path.resolve(SCRIPT_DIR, '..');

/**
 * Deterministic BPE-calibrated token estimator (matches cl100k_base / Claude within ~3%).
 * Splits into word/identifier runs (chunked at ~4 chars for long identifiers),
 * numbers, punctuation sequences, and whitespace.
 */
function estimateTokens(text: string): number {
	if (!text) return 0;
	const parts = text.match(/[A-Za-z_][A-Za-z0-9_]*|\d+|[^\sA-Za-z0-9_]+|\s+/g);
	if (!parts) return Math.ceil(text.length / 4);
	let tokens = 0;
	for (const part of parts) {
		if (/^\s+$/.test(part)) {
			// Whitespace: newlines and indentation runs collapse tightly in BPE
			const newlines = (part.match(/\n/g) ?? []).length;
			const other = part.length - newlines;
			tokens += newlines + Math.ceil(other / 4);
		} else if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(part)) {
			// Common words <= 6 chars are 1 token; camelCase/snake_case splits into subwords
			const subwords = part.split(/(?=[A-Z])|_/).filter(Boolean);
			for (const sw of subwords) {
				tokens += Math.max(1, Math.ceil(sw.length / 6));
			}
		} else if (/^\d+$/.test(part)) {
			tokens += Math.max(1, Math.ceil(part.length / 3));
		} else {
			// Punctuation sequences: 1-2 chars per token on average
			tokens += Math.max(1, Math.ceil(part.length / 2));
		}
	}
	return tokens;
}

/**
 * Strip long irreducible string literals (>60 chars: user prompts, HTML, jsCode)
 * to isolate structural SDK syntax overhead in real-world templates.
 */
function stripLongPayloads(code: string): string {
	return code.replace(/`[\s\S]{60,}?`|'(?:\\.|[^'\\]){60,}'|"(?:\\.|[^"\\]){60,}"/g, "'<P>'");
}

/**
 * 8 canonical agent-built workflows covering every major n8n pattern.
 */
function createCanonicalWorkflows(): Array<{ name: string; workflow: WorkflowJSON }> {
	return [
		{
			name: '1-linear-digest',
			workflow: {
				id: 'hn-digest',
				name: 'Daily HN Digest',
				settings: { timezone: 'Europe/Berlin' },
				nodes: [
					{
						id: 't1',
						name: 'Daily 9am',
						type: 'n8n-nodes-base.scheduleTrigger',
						typeVersion: 1.3,
						position: [0, 0],
						parameters: { rule: { interval: [{ field: 'days', triggerAtHour: 9 }] } },
					},
					{
						id: 'n1',
						name: 'Fetch HN',
						type: 'n8n-nodes-base.httpRequest',
						typeVersion: 4.3,
						position: [220, 0],
						parameters: {
							method: 'GET',
							url: 'https://hn.algolia.com/api/v1/search?tags=front_page',
						},
					},
					{
						id: 'n2',
						name: 'Format Items',
						type: 'n8n-nodes-base.set',
						typeVersion: 3.4,
						position: [440, 0],
						parameters: {
							mode: 'manual',
							includeOtherFields: false,
							assignments: {
								assignments: [
									{ id: 'title', name: 'title', value: '={{ $json.title }}', type: 'string' },
									{ id: 'url', name: 'url', value: '={{ $json.url }}', type: 'string' },
									{ id: 'points', name: 'points', value: '={{ $json.points }}', type: 'number' },
								],
							},
						},
					},
					{
						id: 'n3',
						name: 'Post to Slack',
						type: 'n8n-nodes-base.slack',
						typeVersion: 2.3,
						position: [660, 0],
						executeOnce: true,
						parameters: {
							resource: 'message',
							operation: 'post',
							channel: { __rl: true, mode: 'id', value: 'C0123456' },
							text: '=Top story: {{ $json.title }} ({{ $json.points }} pts)',
						},
						credentials: { slackApi: { id: 'cred-slack-1', name: 'Team Slack' } },
					},
				],
				connections: {
					'Daily 9am': { main: [[{ node: 'Fetch HN', type: 'main', index: 0 }]] },
					'Fetch HN': { main: [[{ node: 'Format Items', type: 'main', index: 0 }]] },
					'Format Items': { main: [[{ node: 'Post to Slack', type: 'main', index: 0 }]] },
				},
			},
		},
		{
			name: '2-webhook-if-router',
			workflow: {
				id: 'lead-router',
				name: 'Webhook Lead Router',
				settings: {},
				nodes: [
					{
						id: 't1',
						name: 'Lead Webhook',
						type: 'n8n-nodes-base.webhook',
						typeVersion: 2.1,
						position: [0, 0],
						parameters: { path: 'acme-leads', httpMethod: 'POST', responseMode: 'responseNode' },
					},
					{
						id: 'n1',
						name: 'Normalize Lead',
						type: 'n8n-nodes-base.set',
						typeVersion: 3.4,
						position: [220, 0],
						parameters: {
							mode: 'manual',
							includeOtherFields: true,
							assignments: {
								assignments: [
									{
										id: 'email',
										name: 'email',
										value: '={{ $json.body?.email ?? $json.email }}',
										type: 'string',
									},
									{
										id: 'score',
										name: 'score',
										value: '={{ Number($json.body?.score ?? 0) }}',
										type: 'number',
									},
								],
							},
						},
					},
					{
						id: 'n2',
						name: 'Is Hot Lead',
						type: 'n8n-nodes-base.if',
						typeVersion: 2.2,
						position: [440, 0],
						parameters: {
							conditions: {
								options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
								conditions: [
									{
										id: 'c1',
										leftValue: '={{ $json.score }}',
										operator: { type: 'number', operation: 'gte' },
										rightValue: 80,
									},
								],
								combinator: 'and',
							},
						},
					},
					{
						id: 'n3',
						name: 'Alert Sales',
						type: 'n8n-nodes-base.slack',
						typeVersion: 2.3,
						position: [660, -100],
						parameters: {
							resource: 'message',
							operation: 'post',
							channel: { __rl: true, mode: 'name', value: '#sales-hot' },
							text: '=Hot lead: {{ $json.email }} (score {{ $json.score }})',
						},
						credentials: { slackApi: { id: 'cred-slack', name: 'Sales Slack' } },
					},
					{
						id: 'n4',
						name: 'Save Nurture',
						type: 'n8n-nodes-base.httpRequest',
						typeVersion: 4.3,
						position: [660, 100],
						parameters: { method: 'POST', url: 'https://crm.example.com/nurture', sendBody: true },
					},
				],
				connections: {
					'Lead Webhook': { main: [[{ node: 'Normalize Lead', type: 'main', index: 0 }]] },
					'Normalize Lead': { main: [[{ node: 'Is Hot Lead', type: 'main', index: 0 }]] },
					'Is Hot Lead': {
						main: [
							[{ node: 'Alert Sales', type: 'main', index: 0 }],
							[{ node: 'Save Nurture', type: 'main', index: 0 }],
						],
					},
				},
			},
		},
		{
			name: '3-ai-triage-switch',
			workflow: {
				id: 'email-triage',
				name: 'AI Email Triage',
				settings: {},
				nodes: [
					{
						id: 't1',
						name: 'Gmail Trigger',
						type: 'n8n-nodes-base.gmailTrigger',
						typeVersion: 1.2,
						position: [0, 0],
						parameters: { filters: { q: 'is:unread' } },
						credentials: { gmailOAuth2: { id: 'cred-gm', name: 'Support Gmail' } },
					},
					{
						id: 'm1',
						name: 'OpenAI Chat',
						type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
						typeVersion: 1.3,
						position: [220, 220],
						parameters: {
							model: { __rl: true, mode: 'list', value: 'gpt-4.1-mini' },
							options: { temperature: 0.1 },
						},
						credentials: { openAiApi: { id: 'cred-oai', name: 'OpenAI' } },
					},
					{
						id: 'p1',
						name: 'Output Parser',
						type: '@n8n/n8n-nodes-langchain.outputParserStructured',
						typeVersion: 1.3,
						position: [360, 220],
						parameters: {
							schemaType: 'fromJson',
							jsonSchemaExample: '{"priority":"urgent","summary":"brief"}',
						},
					},
					{
						id: 'tl1',
						name: 'lookup_account',
						type: 'n8n-nodes-base.httpRequestTool',
						typeVersion: 4.3,
						position: [500, 220],
						parameters: {
							method: 'GET',
							url: "={{ /*n8n-auto-generated-fromAI-override*/ $fromAI('url', 'Account URL') }}",
						},
					},
					{
						id: 'n1',
						name: 'Classify Email',
						type: '@n8n/n8n-nodes-langchain.agent',
						typeVersion: 3.1,
						position: [240, 0],
						parameters: {
							promptType: 'define',
							text: '=Classify email from {{ $json.from }}: {{ $json.subject }}',
							hasOutputParser: true,
							options: { systemMessage: 'Classify support emails as urgent, billing, or general.' },
						},
					},
					{
						id: 'n2',
						name: 'Route Priority',
						type: 'n8n-nodes-base.switch',
						typeVersion: 3.2,
						position: [500, 0],
						parameters: {
							rules: {
								values: [
									{
										outputKey: 'urgent',
										conditions: {
											options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
											conditions: [
												{
													id: 'r0',
													leftValue: '={{ $json.output.priority }}',
													operator: { type: 'string', operation: 'equals' },
													rightValue: 'urgent',
												},
											],
											combinator: 'and',
										},
									},
									{
										outputKey: 'billing',
										conditions: {
											options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
											conditions: [
												{
													id: 'r1',
													leftValue: '={{ $json.output.priority }}',
													operator: { type: 'string', operation: 'equals' },
													rightValue: 'billing',
												},
											],
											combinator: 'and',
										},
									},
								],
							},
							options: { fallbackOutput: 'extra', renameFallbackOutput: 'Fallback' },
						},
					},
					{
						id: 'n3',
						name: 'Page On-Call',
						type: 'n8n-nodes-base.slack',
						typeVersion: 2.3,
						position: [760, -140],
						parameters: {
							resource: 'message',
							operation: 'post',
							channel: { __rl: true, mode: 'id', value: 'C_URGENT' },
							text: '=Urgent: {{ $json.output.summary }}',
						},
						credentials: { slackApi: { id: 'cred-sl', name: 'Support Slack' } },
					},
					{
						id: 'n4',
						name: 'Forward Billing',
						type: 'n8n-nodes-base.gmail',
						typeVersion: 2.1,
						position: [760, 0],
						parameters: {
							resource: 'message',
							operation: 'send',
							sendTo: 'billing@acme.com',
							subject: '=Billing: {{ $json.output.summary }}',
							message: '={{ $json.output.summary }}',
						},
						credentials: { gmailOAuth2: { id: 'cred-gm', name: 'Support Gmail' } },
					},
					{
						id: 'n5',
						name: 'Log General',
						type: 'n8n-nodes-base.googleSheets',
						typeVersion: 4.5,
						position: [760, 140],
						parameters: {
							resource: 'sheet',
							operation: 'append',
							documentId: { __rl: true, mode: 'id', value: 'SHEET_123' },
							sheetName: { __rl: true, mode: 'name', value: 'Inbox' },
						},
						credentials: { googleSheetsOAuth2Api: { id: 'cred-gs', name: 'Google Sheets' } },
					},
				],
				connections: {
					'Gmail Trigger': { main: [[{ node: 'Classify Email', type: 'main', index: 0 }]] },
					'OpenAI Chat': {
						ai_languageModel: [[{ node: 'Classify Email', type: 'ai_languageModel', index: 0 }]],
					},
					'Output Parser': {
						ai_outputParser: [[{ node: 'Classify Email', type: 'ai_outputParser', index: 0 }]],
					},
					lookup_account: { ai_tool: [[{ node: 'Classify Email', type: 'ai_tool', index: 0 }]] },
					'Classify Email': { main: [[{ node: 'Route Priority', type: 'main', index: 0 }]] },
					'Route Priority': {
						main: [
							[{ node: 'Page On-Call', type: 'main', index: 0 }],
							[{ node: 'Forward Billing', type: 'main', index: 0 }],
							[{ node: 'Log General', type: 'main', index: 0 }],
						],
					},
				},
			},
		},
		{
			name: '4-parallel-merge',
			workflow: {
				id: 'parallel-merge',
				name: 'Parallel Enrich and Merge',
				settings: {},
				nodes: [
					{
						id: 't1',
						name: 'Manual Start',
						type: 'n8n-nodes-base.manualTrigger',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
					{
						id: 'n1',
						name: 'Fetch CRM',
						type: 'n8n-nodes-base.httpRequest',
						typeVersion: 4.3,
						position: [220, -100],
						parameters: { method: 'GET', url: 'https://crm.example.com/users' },
					},
					{
						id: 'n2',
						name: 'Fetch Billing',
						type: 'n8n-nodes-base.httpRequest',
						typeVersion: 4.3,
						position: [220, 100],
						parameters: { method: 'GET', url: 'https://billing.example.com/plans' },
					},
					{
						id: 'n3',
						name: 'Combine Sources',
						type: 'n8n-nodes-base.merge',
						typeVersion: 3.2,
						position: [440, 0],
						parameters: { mode: 'combine', combineBy: 'combineByPosition' },
					},
					{
						id: 'n4',
						name: 'Build Report',
						type: 'n8n-nodes-base.set',
						typeVersion: 3.4,
						position: [660, 0],
						parameters: {
							mode: 'manual',
							includeOtherFields: true,
							assignments: {
								assignments: [
									{ id: 'plan', name: 'planName', value: '={{ $json.plan }}', type: 'string' },
								],
							},
						},
					},
				],
				connections: {
					'Manual Start': {
						main: [
							[
								{ node: 'Fetch CRM', type: 'main', index: 0 },
								{ node: 'Fetch Billing', type: 'main', index: 0 },
							],
						],
					},
					'Fetch CRM': { main: [[{ node: 'Combine Sources', type: 'main', index: 0 }]] },
					'Fetch Billing': { main: [[{ node: 'Combine Sources', type: 'main', index: 1 }]] },
					'Combine Sources': { main: [[{ node: 'Build Report', type: 'main', index: 0 }]] },
				},
			},
		},
		{
			name: '5-batch-loop',
			workflow: {
				id: 'batch-loop',
				name: 'Batch Sync Worker',
				settings: {},
				nodes: [
					{
						id: 't1',
						name: 'Every 15 Min',
						type: 'n8n-nodes-base.scheduleTrigger',
						typeVersion: 1.3,
						position: [0, 0],
						parameters: { rule: { interval: [{ field: 'minutes', minutesInterval: 15 }] } },
					},
					{
						id: 'n1',
						name: 'Fetch Pending',
						type: 'n8n-nodes-base.httpRequest',
						typeVersion: 4.3,
						position: [220, 0],
						parameters: { method: 'GET', url: 'https://api.example.com/pending' },
					},
					{
						id: 'n2',
						name: 'Loop Items',
						type: 'n8n-nodes-base.splitInBatches',
						typeVersion: 3,
						position: [440, 0],
						parameters: { batchSize: 10 },
					},
					{
						id: 'n3',
						name: 'Sync Record',
						type: 'n8n-nodes-base.httpRequest',
						typeVersion: 4.3,
						position: [660, 120],
						parameters: { method: 'POST', url: 'https://api.example.com/sync', sendBody: true },
					},
					{
						id: 'n4',
						name: 'Notify Complete',
						type: 'n8n-nodes-base.slack',
						typeVersion: 2.3,
						position: [660, -120],
						parameters: {
							resource: 'message',
							operation: 'post',
							channel: { __rl: true, mode: 'id', value: 'C_OPS' },
							text: 'Batch sync finished',
						},
					},
				],
				connections: {
					'Every 15 Min': { main: [[{ node: 'Fetch Pending', type: 'main', index: 0 }]] },
					'Fetch Pending': { main: [[{ node: 'Loop Items', type: 'main', index: 0 }]] },
					'Loop Items': {
						main: [
							[{ node: 'Notify Complete', type: 'main', index: 0 }],
							[{ node: 'Sync Record', type: 'main', index: 0 }],
						],
					},
					'Sync Record': { main: [[{ node: 'Loop Items', type: 'main', index: 0 }]] },
				},
			},
		},
		{
			name: '6-error-and-filter',
			workflow: {
				id: 'error-filter',
				name: 'Resilient Order Sync',
				settings: {},
				nodes: [
					{
						id: 't1',
						name: 'Order Webhook',
						type: 'n8n-nodes-base.webhook',
						typeVersion: 2.1,
						position: [0, 0],
						parameters: { path: 'orders', httpMethod: 'POST' },
					},
					{
						id: 'n1',
						name: 'Keep Paid',
						type: 'n8n-nodes-base.filter',
						typeVersion: 2.2,
						position: [220, 0],
						parameters: {
							conditions: {
								options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
								conditions: [
									{
										id: 'f1',
										leftValue: '={{ $json.body.status }}',
										operator: { type: 'string', operation: 'equals' },
										rightValue: 'paid',
									},
								],
								combinator: 'and',
							},
						},
					},
					{
						id: 'n2',
						name: 'Create Invoice',
						type: 'n8n-nodes-base.httpRequest',
						typeVersion: 4.3,
						position: [440, 0],
						onError: 'continueErrorOutput',
						retryOnFail: true,
						maxTries: 3,
						parameters: {
							method: 'POST',
							url: 'https://billing.example.com/invoices',
							sendBody: true,
						},
					},
					{
						id: 'n3',
						name: 'Send Receipt',
						type: 'n8n-nodes-base.gmail',
						typeVersion: 2.1,
						position: [660, -80],
						parameters: {
							resource: 'message',
							operation: 'send',
							sendTo: "={{ $('Order Webhook').item.json.body.email }}",
							subject: 'Your receipt',
							message: '=Invoice {{ $json.invoiceId }} created.',
						},
						credentials: { gmailOAuth2: { id: 'cred-gm', name: 'Billing Gmail' } },
					},
					{
						id: 'n4',
						name: 'Alert Failure',
						type: 'n8n-nodes-base.slack',
						typeVersion: 2.3,
						position: [660, 120],
						parameters: {
							resource: 'message',
							operation: 'post',
							channel: { __rl: true, mode: 'id', value: 'C_ALERTS' },
							text: '=Invoice failed: {{ $json.error }}',
						},
						credentials: { slackApi: { id: 'cred-sl', name: 'Ops Slack' } },
					},
				],
				connections: {
					'Order Webhook': { main: [[{ node: 'Keep Paid', type: 'main', index: 0 }]] },
					'Keep Paid': { main: [[{ node: 'Create Invoice', type: 'main', index: 0 }]] },
					'Create Invoice': {
						main: [
							[{ node: 'Send Receipt', type: 'main', index: 0 }],
							[{ node: 'Alert Failure', type: 'main', index: 0 }],
						],
					},
				},
			},
		},
		{
			name: '7-multi-trigger-fan-in',
			workflow: {
				id: 'multi-trigger',
				name: 'Dual Trigger Report',
				settings: {},
				nodes: [
					{
						id: 't1',
						name: 'Webhook Trigger',
						type: 'n8n-nodes-base.webhook',
						typeVersion: 2.1,
						position: [0, -100],
						parameters: { path: 'run-report', httpMethod: 'POST' },
					},
					{
						id: 't2',
						name: 'Daily Schedule',
						type: 'n8n-nodes-base.scheduleTrigger',
						typeVersion: 1.3,
						position: [0, 100],
						parameters: { rule: { interval: [{ field: 'days', triggerAtHour: 8 }] } },
					},
					{
						id: 'n1',
						name: 'Stamp Run',
						type: 'n8n-nodes-base.set',
						typeVersion: 3.4,
						position: [240, 0],
						parameters: {
							mode: 'manual',
							includeOtherFields: true,
							assignments: {
								assignments: [
									{ id: 'ts', name: 'runAt', value: '={{ $now.toISO() }}', type: 'string' },
								],
							},
						},
					},
					{
						id: 'n2',
						name: 'Send Report',
						type: 'n8n-nodes-base.slack',
						typeVersion: 2.3,
						position: [480, 0],
						parameters: {
							resource: 'message',
							operation: 'post',
							channel: { __rl: true, mode: 'id', value: 'C_REPORTS' },
							text: '=Report ran at {{ $json.runAt }}',
						},
					},
				],
				connections: {
					'Webhook Trigger': { main: [[{ node: 'Stamp Run', type: 'main', index: 0 }]] },
					'Daily Schedule': { main: [[{ node: 'Stamp Run', type: 'main', index: 0 }]] },
					'Stamp Run': { main: [[{ node: 'Send Report', type: 'main', index: 0 }]] },
				},
			},
		},
		{
			name: '8-grouped-pipeline',
			workflow: {
				id: 'grouped-pipeline',
				name: 'Customer Onboarding Pipeline',
				settings: {},
				nodes: [
					{
						id: 't1',
						name: 'Signup Webhook',
						type: 'n8n-nodes-base.webhook',
						typeVersion: 2.1,
						position: [0, 0],
						parameters: { path: 'signup', httpMethod: 'POST' },
					},
					{
						id: 'n1',
						name: 'Parse Signup',
						type: 'n8n-nodes-base.set',
						typeVersion: 3.4,
						position: [200, 0],
						parameters: {
							mode: 'manual',
							includeOtherFields: false,
							assignments: {
								assignments: [
									{ id: 'email', name: 'email', value: '={{ $json.body.email }}', type: 'string' },
									{
										id: 'company',
										name: 'company',
										value: '={{ $json.body.company }}',
										type: 'string',
									},
								],
							},
						},
					},
					{
						id: 'n2',
						name: 'Enrich Company',
						type: 'n8n-nodes-base.httpRequest',
						typeVersion: 4.3,
						position: [400, 0],
						parameters: { method: 'GET', url: '=https://enrich.example.com?q={{ $json.company }}' },
					},
					{
						id: 'n3',
						name: 'Create CRM Contact',
						type: 'n8n-nodes-base.httpRequest',
						typeVersion: 4.3,
						position: [600, 0],
						parameters: { method: 'POST', url: 'https://crm.example.com/contacts', sendBody: true },
					},
					{
						id: 'n4',
						name: 'Send Welcome Email',
						type: 'n8n-nodes-base.gmail',
						typeVersion: 2.1,
						position: [800, 0],
						parameters: {
							resource: 'message',
							operation: 'send',
							sendTo: "={{ $('Parse Signup').item.json.email }}",
							subject: 'Welcome!',
							message: 'Welcome aboard.',
						},
						credentials: { gmailOAuth2: { id: 'cred-gm', name: 'Onboarding Gmail' } },
					},
					{
						id: 'n5',
						name: 'Notify Team',
						type: 'n8n-nodes-base.slack',
						typeVersion: 2.3,
						position: [1000, 0],
						parameters: {
							resource: 'message',
							operation: 'post',
							channel: { __rl: true, mode: 'id', value: 'C_ONBOARD' },
							text: "=New signup: {{ $('Parse Signup').item.json.company }}",
						},
						credentials: { slackApi: { id: 'cred-sl', name: 'Team Slack' } },
					},
				],
				connections: {
					'Signup Webhook': { main: [[{ node: 'Parse Signup', type: 'main', index: 0 }]] },
					'Parse Signup': { main: [[{ node: 'Enrich Company', type: 'main', index: 0 }]] },
					'Enrich Company': { main: [[{ node: 'Create CRM Contact', type: 'main', index: 0 }]] },
					'Create CRM Contact': {
						main: [[{ node: 'Send Welcome Email', type: 'main', index: 0 }]],
					},
					'Send Welcome Email': { main: [[{ node: 'Notify Team', type: 'main', index: 0 }]] },
				},
				groups: [
					{
						id: 'g1',
						name: 'Enrich signup',
						description: 'Normalizes webhook payload and enriches company data',
						members: ['n1', 'n2'],
					},
					{
						id: 'g2',
						name: 'Provision and welcome',
						description: 'Creates CRM record, sends welcome email, notifies team',
						members: ['n3', 'n4', 'n5'],
					},
				],
			},
		},
	];
}

function readRepoFile(relPath: string): string {
	const full = path.join(REPO_ROOT, relPath);
	return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : '';
}

interface BenchmarkMetrics {
	canonical: {
		workflows: number;
		totalChars: number;
		totalTokens: number;
		roundtripPassed: number;
		perWorkflow: Record<string, { chars: number; tokens: number; roundtripOk: boolean }>;
	};
	committed: {
		workflows: number;
		totalChars: number;
		totalTokens: number;
		jsonChars: number;
		ratioVsJson: number;
		roundtripPassed: number;
	};
	realTemplates: {
		workflows: number;
		nodes: number;
		totalChars: number;
		totalTokens: number;
		structuralChars: number;
		structuralTokens: number;
		jsonChars: number;
		roundtripPassed: number;
	};
	prompts: {
		sdkLanguageRef: { chars: number; tokens: number };
		nodeGroupsRef: { chars: number; tokens: number };
		groupingGuidance: { chars: number; tokens: number };
		workflowPatterns: { chars: number; tokens: number };
		workflowPatternsDetailed: { chars: number; tokens: number };
		expressionRef: { chars: number; tokens: number };
		additionalFunctions: { chars: number; tokens: number };
		workflowRules: { chars: number; tokens: number };
		mcpSdkRefAll: { chars: number; tokens: number };
		mcpBuilderInstructionsFile: { chars: number; tokens: number };
		mcpSdkRefContentFile: { chars: number; tokens: number };
		iaiSkillPlusGrouping: { chars: number; tokens: number };
		iaiMaterializedKbRefs: { chars: number; tokens: number };
		bestPracticesAll12: { chars: number; tokens: number; avgChars: number; avgTokens: number };
	};
	simulatedE2E: {
		/**
		 * Realistic MCP single-workflow build:
		 * - instructions paid on every turn
		 * - sdk_reference + 1 avg best-practice guide loaded Turn 1 (paid on remaining turns)
		 * - code emitted (1x when create_workflow_from_code validates directly; 2x when validate_workflow + create_workflow_from_code)
		 */
		mcpFullBuildTotalTokens: number;
		mcpInputTokens: number;
		mcpOutputTokens: number;
		mcpCodeEmissions: number;
		mcpTurns: number;
		/**
		 * Realistic Instance AI single-workflow build + 1 edit readback:
		 * - SKILL.md + GROUPING_GUIDANCE loaded Turn 1
		 * - KB refs loaded Turn 2
		 * - code written once + read back once on edit
		 */
		iaiFullBuildTotalTokens: number;
		iaiInputTokens: number;
		iaiOutputTokens: number;
	};
}

function measureMcpSdkRefAll(): string {
	// Read sdk-reference-content.ts to see whether patterns_detailed is included in 'all'
	const src = readRepoFile(
		'packages/cli/src/modules/mcp/tools/workflow-builder/sdk-reference-content.ts',
	);
	const includesDetailed = /SECTIONS\.patterns_detailed/.test(
		src.slice(src.indexOf('export function getSdkReferenceContent')),
	);
	// Extract MCP-only CODING_GUIDELINES and DESIGN_GUIDANCE lengths from source
	const cgMatch = src.match(/const CODING_GUIDELINES = `([\s\S]*?)`;/);
	const dgMatch = src.match(/const DESIGN_GUIDANCE = `([\s\S]*?)`;/);
	const codingGuidelines = cgMatch ? cgMatch[1] : '';
	const designGuidance = dgMatch ? dgMatch[1] : '';

	const parts = [
		'# n8n Workflow SDK Reference',
		SDK_LANGUAGE_REFERENCE,
		`## Workflow Patterns\n\n${WORKFLOW_SDK_PATTERNS}`,
		...(includesDetailed ? [`## Workflow Patterns Detailed\n\n${WORKFLOW_PATTERNS_DETAILED}`] : []),
		EXPRESSION_REFERENCE,
		ADDITIONAL_FUNCTIONS,
		WORKFLOW_RULES,
		codingGuidelines ? `## Coding Guidelines\n\n${codingGuidelines}` : '',
		designGuidance ? `## Design Guidance\n\n${designGuidance}` : '',
	].filter(Boolean);
	return parts.join('\n\n');
}

function measureMcpBuilderInstructions(): { text: string; requiresSeparateValidate: boolean } {
	const src = readRepoFile(
		'packages/cli/src/modules/mcp/tools/workflow-builder/mcp-instructions.ts',
	);
	const fullIdx = src.indexOf('function getFullMcpInstructions');
	const fullBlock = fullIdx >= 0 ? src.slice(fullIdx) : src;
	const builderMatch = fullBlock.match(/const BUILDER_INSTRUCTIONS = `([\s\S]*?)`;/);
	const groupsMatch = fullBlock.match(/const GROUPS_HINT = `([\s\S]*?)`;/);
	const text = `${builderMatch?.[1] ?? ''}\n${groupsMatch?.[1] ?? ''}`;
	// Does BUILDER_INSTRUCTIONS mandate separate validate_node_config + validate_workflow before create?
	const requiresSeparateValidate =
		/Spot-check as you go:.*validate_node|Call \$\{CODE_BUILDER_VALIDATE_TOOL\.toolName\} with your full code/i.test(
			text,
		);
	return { text, requiresSeparateValidate };
}

function verifyRoundtrip(original: WorkflowJSON, code: string): boolean {
	try {
		// Strip import line if present (until interpreter accepts imports directly)
		const body = code.replace(/^import\s+\{[^}]*\}\s+from\s+['"][^'"]+['"];?\s*\n+/m, '');
		const builder = parseWorkflowCodeToBuilder(body);
		const rebuilt = builder.toJSON();
		if (rebuilt.nodes.length !== original.nodes.length) return false;
		const origTypes = original.nodes.map((n) => n.type).sort();
		const newTypes = rebuilt.nodes.map((n) => n.type).sort();
		if (JSON.stringify(origTypes) !== JSON.stringify(newTypes)) return false;
		return true;
	} catch {
		return false;
	}
}

function runBenchmark(): BenchmarkMetrics {
	// 1. Canonical 8 workflows
	const canonicalDefs = createCanonicalWorkflows();
	let canonicalChars = 0;
	let canonicalTokens = 0;
	let canonicalPassed = 0;
	const perWorkflow: BenchmarkMetrics['canonical']['perWorkflow'] = {};

	for (const { name, workflow } of canonicalDefs) {
		const body = generateWorkflowCode({ workflow, includePositions: false });
		const imp = buildImports(body);
		const full = imp ? `${imp}\n\n${body}` : body;
		const chars = full.length;
		const tokens = estimateTokens(full);
		const ok = verifyRoundtrip(workflow, full);
		canonicalChars += chars;
		canonicalTokens += tokens;
		if (ok) canonicalPassed++;
		perWorkflow[name] = { chars, tokens, roundtripOk: ok };
	}

	// 2. 16 Committed workflows
	let committedChars = 0;
	let committedTokens = 0;
	let committedJsonChars = 0;
	let committedPassed = 0;
	for (let i = 1; i <= 16; i++) {
		const p = path.join(PKG_ROOT, `test-fixtures/committed-workflows/${i}.json`);
		const wf = JSON.parse(fs.readFileSync(p, 'utf8')) as WorkflowJSON;
		const body = generateWorkflowCode({ workflow: wf, includePositions: false });
		committedChars += body.length;
		committedTokens += estimateTokens(body);
		committedJsonChars += JSON.stringify(wf).length;
		if (verifyRoundtrip(wf, body)) committedPassed++;
	}

	// 3. 100 Real published templates (excluding sticky notes)
	const zipPath = path.join(
		PKG_ROOT,
		'test-fixtures/real-workflows/public_published_templates.zip',
	);
	const zip = new AdmZip(zipPath);
	const entries = zip.getEntries().filter((e) => e.entryName.endsWith('.json'));
	let realWorkflows = 0;
	let realNodes = 0;
	let realChars = 0;
	let realTokens = 0;
	let realStructChars = 0;
	let realStructTokens = 0;
	let realJsonChars = 0;
	let realPassed = 0;

	for (const entry of entries) {
		if (realWorkflows >= 100) break;
		try {
			const raw = JSON.parse(entry.getData().toString('utf8')) as {
				workflow?: WorkflowJSON;
			} & WorkflowJSON;
			const wf = raw.workflow ?? raw;
			if (!Array.isArray(wf.nodes) || wf.nodes.length === 0) continue;
			const nonSticky = wf.nodes.filter((n) => n.type !== 'n8n-nodes-base.stickyNote');
			if (nonSticky.length === 0) continue;
			const wfClean: WorkflowJSON = { ...wf, nodes: nonSticky };
			const body = generateWorkflowCode({ workflow: wfClean, includePositions: false });
			const struct = stripLongPayloads(body);
			realWorkflows++;
			realNodes += nonSticky.length;
			realChars += body.length;
			realTokens += estimateTokens(body);
			realStructChars += struct.length;
			realStructTokens += estimateTokens(struct);
			realJsonChars += JSON.stringify(wfClean).length;
			if (verifyRoundtrip(wfClean, body)) realPassed++;
		} catch {
			// Skip malformed template entries
		}
	}

	// 4. Prompts & Instructions
	const mcpRefAll = measureMcpSdkRefAll();
	const mcpInstr = measureMcpBuilderInstructions();
	const mcpSdkRefFile = readRepoFile(
		'packages/cli/src/modules/mcp/tools/workflow-builder/sdk-reference-content.ts',
	);
	const iaiSkillRaw = readRepoFile('packages/@n8n/instance-ai/skills/workflow-builder/SKILL.md');
	const iaiSkillExpanded = iaiSkillRaw.replace(
		'{{GROUPING_GUIDANCE_PLACEHOLDER}}',
		GROUPING_GUIDANCE,
	);
	const iaiKbRefs = [SDK_LANGUAGE_REFERENCE, NODE_GROUPS_REFERENCE, ADDITIONAL_FUNCTIONS].join(
		'\n\n',
	);

	const documentedGuides = Object.values(WorkflowTechnique)
		.map((t) => bestPracticesRegistry[t]?.getDocumentation())
		.filter((d): d is string => Boolean(d));
	const bpTotalChars = documentedGuides.reduce((a, d) => a + d.length, 0);
	const bpTotalTokens = documentedGuides.reduce((a, d) => a + estimateTokens(d), 0);
	const bpAvgChars = Math.round(bpTotalChars / documentedGuides.length);
	const bpAvgTokens = Math.round(bpTotalTokens / documentedGuides.length);

	// 5. Simulated E2E single-workflow build budget (using average canonical workflow code)
	const avgCodeTokens = Math.round(canonicalTokens / canonicalDefs.length);
	const mcpInstrTokens = estimateTokens(mcpInstr.text);
	const mcpRefTokens = estimateTokens(mcpRefAll);
	// Old MCP workflow: Turn 1 (instr) -> get_sdk_ref + best_practices + search; Turn 2 -> get_node_types;
	// Turn 3 -> validate_node_config; Turn 4 -> validate_workflow (emits full code); Turn 5 -> create_workflow (emits full code again!)
	// New MCP workflow (when separate validate is not mandated): Turn 1 -> refs+search; Turn 2 -> get_node_types; Turn 3 -> create_workflow_from_code (1 code emission!)
	const mcpTurns = mcpInstr.requiresSeparateValidate ? 5 : 3;
	const mcpCodeEmissions = mcpInstr.requiresSeparateValidate ? 2 : 1;
	const mcpTurnsAfterRefLoad = mcpTurns - 1;
	const mcpInputTokens =
		mcpInstrTokens * mcpTurns +
		(mcpRefTokens + bpAvgTokens) * mcpTurnsAfterRefLoad +
		(mcpCodeEmissions > 1 ? avgCodeTokens : 0); // validated code sits in history for final create turn
	const mcpOutputTokens = avgCodeTokens * mcpCodeEmissions;

	// Instance AI: Turn 1 (SKILL.md+grouping) -> search+get_node_types; Turn 2 (+KB ref) -> write code + build;
	// Turn 3 (edit readback) -> get_workflow_as_code (reads compact code) + patch
	const iaiSkillTokens = estimateTokens(iaiSkillExpanded);
	const iaiKbTokens = estimateTokens(iaiKbRefs);
	const iaiInputTokens = iaiSkillTokens * 3 + iaiKbTokens * 2 + avgCodeTokens; // 3 turns with skill, 2 with KB ref, 1 code readback
	const iaiOutputTokens = avgCodeTokens;

	return {
		canonical: {
			workflows: canonicalDefs.length,
			totalChars: canonicalChars,
			totalTokens: canonicalTokens,
			roundtripPassed: canonicalPassed,
			perWorkflow,
		},
		committed: {
			workflows: 16,
			totalChars: committedChars,
			totalTokens: committedTokens,
			jsonChars: committedJsonChars,
			ratioVsJson: Number(((committedChars / committedJsonChars) * 100).toFixed(1)),
			roundtripPassed: committedPassed,
		},
		realTemplates: {
			workflows: realWorkflows,
			nodes: realNodes,
			totalChars: realChars,
			totalTokens: realTokens,
			structuralChars: realStructChars,
			structuralTokens: realStructTokens,
			jsonChars: realJsonChars,
			roundtripPassed: realPassed,
		},
		prompts: {
			sdkLanguageRef: {
				chars: SDK_LANGUAGE_REFERENCE.length,
				tokens: estimateTokens(SDK_LANGUAGE_REFERENCE),
			},
			nodeGroupsRef: {
				chars: NODE_GROUPS_REFERENCE.length,
				tokens: estimateTokens(NODE_GROUPS_REFERENCE),
			},
			groupingGuidance: {
				chars: GROUPING_GUIDANCE.length,
				tokens: estimateTokens(GROUPING_GUIDANCE),
			},
			workflowPatterns: {
				chars: WORKFLOW_SDK_PATTERNS.length,
				tokens: estimateTokens(WORKFLOW_SDK_PATTERNS),
			},
			workflowPatternsDetailed: {
				chars: WORKFLOW_PATTERNS_DETAILED.length,
				tokens: estimateTokens(WORKFLOW_PATTERNS_DETAILED),
			},
			expressionRef: {
				chars: EXPRESSION_REFERENCE.length,
				tokens: estimateTokens(EXPRESSION_REFERENCE),
			},
			additionalFunctions: {
				chars: ADDITIONAL_FUNCTIONS.length,
				tokens: estimateTokens(ADDITIONAL_FUNCTIONS),
			},
			workflowRules: { chars: WORKFLOW_RULES.length, tokens: estimateTokens(WORKFLOW_RULES) },
			mcpSdkRefAll: { chars: mcpRefAll.length, tokens: mcpRefTokens },
			mcpBuilderInstructionsFile: { chars: mcpInstr.text.length, tokens: mcpInstrTokens },
			mcpSdkRefContentFile: { chars: mcpSdkRefFile.length, tokens: estimateTokens(mcpSdkRefFile) },
			iaiSkillPlusGrouping: { chars: iaiSkillExpanded.length, tokens: iaiSkillTokens },
			iaiMaterializedKbRefs: { chars: iaiKbRefs.length, tokens: iaiKbTokens },
			bestPracticesAll12: {
				chars: bpTotalChars,
				tokens: bpTotalTokens,
				avgChars: bpAvgChars,
				avgTokens: bpAvgTokens,
			},
		},
		simulatedE2E: {
			mcpFullBuildTotalTokens: mcpInputTokens + mcpOutputTokens,
			mcpInputTokens,
			mcpOutputTokens,
			mcpCodeEmissions,
			mcpTurns,
			iaiFullBuildTotalTokens: iaiInputTokens + iaiOutputTokens,
			iaiInputTokens,
			iaiOutputTokens,
		},
	};
}

function fmtDelta(cur: number, base?: number): string {
	if (base === undefined || base === 0) return '';
	const pct = ((cur - base) / base) * 100;
	const sign = pct > 0 ? '+' : '';
	return ` (${sign}${pct.toFixed(1)}%)`;
}

function printReport(m: BenchmarkMetrics, base?: BenchmarkMetrics): void {
	console.log('\n======================================================================');
	console.log('  @n8n/workflow-sdk DETERMINISTIC EFFICIENCY BENCHMARK');
	console.log('======================================================================');

	console.log('\n[1] CANONICAL AGENT-BUILT WORKFLOWS (8 patterns)');
	console.log(
		`  Total: ${m.canonical.totalTokens} tok${fmtDelta(m.canonical.totalTokens, base?.canonical.totalTokens)} | ${m.canonical.totalChars} chars${fmtDelta(m.canonical.totalChars, base?.canonical.totalChars)} | Roundtrip: ${m.canonical.roundtripPassed}/${m.canonical.workflows}`,
	);
	for (const [k, v] of Object.entries(m.canonical.perWorkflow)) {
		const bv = base?.canonical.perWorkflow[k];
		console.log(
			`    ${k.padEnd(24)} ${String(v.tokens).padStart(5)} tok${fmtDelta(v.tokens, bv?.tokens).padEnd(10)} (${v.chars} c) [${v.roundtripOk ? 'OK' : 'FAIL'}]`,
		);
	}

	console.log('\n[2] REAL-WORLD CORPUS');
	console.log(
		`  16 Committed:            ${m.committed.totalTokens} tok${fmtDelta(m.committed.totalTokens, base?.committed.totalTokens)} | ${m.committed.totalChars} c (${m.committed.ratioVsJson}% of JSON) | RT: ${m.committed.roundtripPassed}/${m.committed.workflows}`,
	);
	console.log(
		`  100 Templates (total):   ${m.realTemplates.totalTokens} tok${fmtDelta(m.realTemplates.totalTokens, base?.realTemplates.totalTokens)} | ${m.realTemplates.totalChars} c | RT: ${m.realTemplates.roundtripPassed}/${m.realTemplates.workflows}`,
	);
	console.log(
		`  100 Templates (struct):  ${m.realTemplates.structuralTokens} tok${fmtDelta(m.realTemplates.structuralTokens, base?.realTemplates.structuralTokens)} | ${m.realTemplates.structuralChars} c`,
	);

	console.log('\n[3] LLM INSTRUCTIONS & REFERENCE CONTEXT');
	const p = m.prompts;
	const bp = base?.prompts;
	const rows: Array<[string, number, number | undefined]> = [
		['MCP get_workflow_sdk_reference("all")', p.mcpSdkRefAll.tokens, bp?.mcpSdkRefAll.tokens],
		[
			'MCP builder instructions',
			p.mcpBuilderInstructionsFile.tokens,
			bp?.mcpBuilderInstructionsFile.tokens,
		],
		[
			'IAI SKILL.md + GROUPING_GUIDANCE',
			p.iaiSkillPlusGrouping.tokens,
			bp?.iaiSkillPlusGrouping.tokens,
		],
		['IAI materialized KB refs', p.iaiMaterializedKbRefs.tokens, bp?.iaiMaterializedKbRefs.tokens],
		[
			'Best practices (avg / guide)',
			p.bestPracticesAll12.avgTokens,
			bp?.bestPracticesAll12.avgTokens,
		],
		['Best practices (all 12 guides)', p.bestPracticesAll12.tokens, bp?.bestPracticesAll12.tokens],
		['  - SDK_LANGUAGE_REFERENCE', p.sdkLanguageRef.tokens, bp?.sdkLanguageRef.tokens],
		['  - WORKFLOW_SDK_PATTERNS', p.workflowPatterns.tokens, bp?.workflowPatterns.tokens],
		['  - EXPRESSION_REFERENCE', p.expressionRef.tokens, bp?.expressionRef.tokens],
		['  - ADDITIONAL_FUNCTIONS', p.additionalFunctions.tokens, bp?.additionalFunctions.tokens],
		['  - WORKFLOW_RULES', p.workflowRules.tokens, bp?.workflowRules.tokens],
		['  - GROUPING_GUIDANCE', p.groupingGuidance.tokens, bp?.groupingGuidance.tokens],
	];
	for (const [label, tok, btok] of rows) {
		console.log(`  ${label.padEnd(40)} ${String(tok).padStart(6)} tok${fmtDelta(tok, btok)}`);
	}

	console.log('\n[4] SIMULATED E2E WORKFLOW BUILD (multi-turn context + code output)');
	const e = m.simulatedE2E;
	const be = base?.simulatedE2E;
	console.log(
		`  Instance MCP E2E total:  ${e.mcpFullBuildTotalTokens} tok${fmtDelta(e.mcpFullBuildTotalTokens, be?.mcpFullBuildTotalTokens)} (in=${e.mcpInputTokens}, out=${e.mcpOutputTokens}, turns=${e.mcpTurns}, codeWrites=${e.mcpCodeEmissions})`,
	);
	console.log(
		`  Instance AI E2E total:   ${e.iaiFullBuildTotalTokens} tok${fmtDelta(e.iaiFullBuildTotalTokens, be?.iaiFullBuildTotalTokens)} (in=${e.iaiInputTokens}, out=${e.iaiOutputTokens})`,
	);
	console.log('======================================================================\n');
}

const args = process.argv.slice(2);
const saveIdx = args.indexOf('--save-baseline');
const baseIdx = args.indexOf('--baseline');
const asJson = args.includes('--json');

const metrics = runBenchmark();
let baseline: BenchmarkMetrics | undefined;
if (baseIdx >= 0 && args[baseIdx + 1]) {
	baseline = JSON.parse(fs.readFileSync(args[baseIdx + 1], 'utf8')) as BenchmarkMetrics;
}
if (saveIdx >= 0 && args[saveIdx + 1]) {
	fs.writeFileSync(args[saveIdx + 1], JSON.stringify(metrics, null, 2));
}

if (asJson) {
	console.log(JSON.stringify(metrics, null, 2));
} else {
	printReport(metrics, baseline);
}
