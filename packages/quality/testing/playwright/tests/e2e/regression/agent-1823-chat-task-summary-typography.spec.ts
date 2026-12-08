import type {
	AgentChatMessagesResponse,
	AgentN8nChatAgentDetails,
	AgentN8nChatThreadSummary,
	AgentPersistedMessageDto,
} from '@n8n/api-types';
import type { Locator } from '@playwright/test';
import { nanoid } from 'nanoid';

import { setContextModuleSettings } from '../../../config/intercepts';
import { expect, test } from '../../../fixtures/base';
import type { n8nPage } from '../../../pages/n8nPage';
import type { ApiHelpers } from '../../../services/api-helper';
import type { TestRequirements } from '../../../Types';

const PLAN_ID = '11111111-1111-4111-8111-111111111111';
const TASK_ID = '00000000-0000-4000-8000-000000000001';

const USER_PROMPT = 'Write an update for 4th Dec';
const REGULAR_ASSISTANT_REPLY = 'Here is the regular morning brief summary without a closed plan.';
const TASK_SUMMARY_REPLY =
	'No verifiable news sources were retrieved for Friday, December 4, 2026.';

test.use({
	capability: {
		env: {
			N8N_ENABLED_MODULES: 'agents,instance-ai',
			TEST_ISOLATION: 'agent-1823-chat-task-summary-typography',
		},
	},
});

async function getFontSizePx(locator: Locator): Promise<number> {
	return await locator.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
}

async function openAgentChatThread(
	n8n: n8nPage,
	api: ApiHelpers,
	setupRequirements: (requirements: TestRequirements) => Promise<void>,
	messages: AgentPersistedMessageDto[],
): Promise<void> {
	await setupRequirements({
		storage: {
			N8N_EXPERIMENT_OVERRIDES: JSON.stringify({ '125_agents_n8n_chat': 'variant-a' }),
		},
	});
	setContextModuleSettings(n8n.page.context(), {
		'instance-ai': { enabled: true, setupCompleted: true },
		agents: { enabled: true },
	});

	const { id: projectId, name: projectName } = await api.projects.getMyPersonalProject();
	const agentId = nanoid();
	const threadId = nanoid();
	const agent: AgentN8nChatAgentDetails = {
		id: agentId,
		name: 'Morning News Brief',
		description: 'Prepares a daily news summary.',
		project: { id: projectId, name: projectName },
		attachments: { image: false, pdf: false, audio: false },
		availableInChat: true,
		subAgents: [],
	};
	const threadSummary: AgentN8nChatThreadSummary = {
		id: threadId,
		title: 'Daily news update',
		firstMessage: USER_PROMPT,
		updatedAt: '2026-12-08T15:21:36.000Z',
		agent: {
			id: agentId,
			name: agent.name,
			projectId,
		},
	};
	const messagesEnvelope: AgentChatMessagesResponse = {
		messages,
		openSuspensions: [],
		activeExecutionId: null,
		nextCursor: null,
	};

	await n8n.page.route(`**/rest/agents/v2/n8n-chat/agents/${agentId}`, async (route) => {
		await route.fulfill({ json: { data: agent } });
	});
	await n8n.page.route(`**/rest/agents/v2/n8n-chat/threads/${threadId}`, async (route) => {
		await route.fulfill({ json: { data: threadSummary } });
	});
	await n8n.page.route('**/rest/agents/v2/n8n-chat/threads?*', async (route) => {
		await route.fulfill({ json: { data: [threadSummary], nextCursor: null } });
	});
	await n8n.page.route(
		`**/rest/projects/${projectId}/agents/v2/${agentId}/n8n-chat/${threadId}/messages*`,
		async (route) => {
			await route.fulfill({ json: { data: messagesEnvelope } });
		},
	);
	await n8n.page.route(
		`**/rest/projects/${projectId}/agents/v2/${agentId}/n8n-chat/${threadId}/queue`,
		async (route) => {
			await route.fulfill({ json: { data: { items: [], steerableExecutionId: null } } });
		},
	);
	await n8n.page.route(
		`**/rest/projects/${projectId}/agents/v2/${agentId}/n8n-chat/${threadId}/plan`,
		async (route) => {
			await route.fulfill({ json: { data: null } });
		},
	);
	await n8n.page.route(
		`**/rest/projects/${projectId}/agents/v2/${agentId}/n8n-chat/${threadId}/background-tasks`,
		async (route) => {
			await route.fulfill({ json: { data: { tasks: [] } } });
		},
	);
	await n8n.page.route(
		`**/rest/projects/${projectId}/agents/v2/${agentId}/n8n-chat/${threadId}/task-cancellation`,
		async (route) => {
			await route.fulfill({ json: { data: null } });
		},
	);

	// Use a desktop viewport so the chat column is at least 55ch wide and N8nChatMessage sets md text.
	await n8n.page.setViewportSize({ width: 1536, height: 960 });
	await n8n.start.fromHome();
	await n8n.instanceAi.gotoAgentChat(agentId, threadId);
	await n8n.page.evaluate(async () => {
		await document.fonts.ready;
	});
}

// AGENT-1823: In n8n Chat on wide screens, an assistant reply rendered through
// AgentChatTaskSummary after a completed plan must not shrink below the user message
// bubble and the tool call list labels.
test.describe(
	'AGENT-1823: Agent chat reply typography',
	{
		annotation: [
			{ type: 'owner', description: 'Agent' },
			{ type: 'issue', description: 'AGENT-1823' },
		],
	},
	() => {
		test('matches the user message and tool call font size for a regular assistant reply', async ({
			n8n,
			api,
			setupRequirements,
		}) => {
			const messages: AgentPersistedMessageDto[] = [
				{
					id: 'exec-1:user',
					role: 'user',
					executionId: 'exec-1',
					content: [{ type: 'text', text: USER_PROMPT }],
				},
				{
					id: 'exec-1:tools',
					role: 'assistant',
					executionId: 'exec-1',
					executionStatus: 'success',
					content: [
						{
							type: 'tool-call',
							toolCallId: 'tc-1',
							toolName: 'get_environment',
							input: {},
							state: 'resolved',
							output: { timezone: 'UTC' },
						},
						{
							type: 'tool-call',
							toolCallId: 'tc-2',
							toolName: 'web_search',
							input: { query: 'news update' },
							state: 'resolved',
							output: { results: [] },
						},
					],
				},
				{
					id: 'exec-1:reply',
					role: 'assistant',
					executionId: 'exec-1',
					executionStatus: 'success',
					content: [{ type: 'text', text: REGULAR_ASSISTANT_REPLY }],
				},
			];

			await openAgentChatThread(n8n, api, setupRequirements, messages);

			const userMessage = n8n.instanceAi.agentChatMessages.getUserMessageText(USER_PROMPT);
			const toolCallsToggle = n8n.instanceAi.agentChatMessages.getToolCallsToggle('2 tool calls');
			const toolCallsLabel =
				n8n.instanceAi.agentChatMessages.getToolCallsToggleLabel('2 tool calls');
			const assistantReply =
				n8n.instanceAi.agentChatMessages.getAssistantReplyText(REGULAR_ASSISTANT_REPLY);

			await expect(userMessage).toBeVisible();
			await expect(toolCallsToggle).toBeVisible();
			await expect(assistantReply).toBeVisible();

			await toolCallsToggle.click();
			const toolStepLabel =
				n8n.instanceAi.agentChatMessages.getToolCallStepLabel('Get environment');
			await expect(toolStepLabel).toBeVisible();
			await expect(
				n8n.instanceAi.agentChatMessages.getToolCallStepLabel('Web search'),
			).toBeVisible();

			const userFontSize = await getFontSizePx(userMessage);
			const toolToggleFontSize = await getFontSizePx(toolCallsLabel);
			const toolStepFontSize = await getFontSizePx(toolStepLabel);
			const replyFontSize = await getFontSizePx(assistantReply);

			// Confirm the wide-column container query (>= 55ch) is active (16px instead of 14px).
			expect(userFontSize).toBeGreaterThan(14);
			expect(replyFontSize).toBeGreaterThanOrEqual(toolToggleFontSize);
			expect(replyFontSize).toBeGreaterThanOrEqual(toolStepFontSize);
			expect(replyFontSize).toBe(userFontSize);
		});

		test('does not shrink the assistant reply below the user message and tool calls after a closed plan', async ({
			n8n,
			api,
			setupRequirements,
		}) => {
			const openPlan = {
				planId: PLAN_ID,
				revision: 1,
				closed: false,
				document: {
					title: 'Morning News Brief',
					items: [
						{ id: TASK_ID, kind: 'task', title: 'Retrieve news sources', status: 'in_progress' },
					],
				},
			};
			const closedPlan = {
				...openPlan,
				revision: 2,
				closed: true,
				document: {
					...openPlan.document,
					items: [{ id: TASK_ID, kind: 'task', title: 'Retrieve news sources', status: 'done' }],
				},
			};
			const messages: AgentPersistedMessageDto[] = [
				{
					id: 'exec-1:user',
					role: 'user',
					executionId: 'exec-1',
					content: [{ type: 'text', text: USER_PROMPT }],
				},
				{
					id: 'exec-1:tools',
					role: 'assistant',
					executionId: 'exec-1',
					executionStatus: 'success',
					content: [
						{
							type: 'tool-call',
							toolCallId: 'tc-1',
							toolName: 'create_plan',
							input: { title: 'Morning News Brief' },
							state: 'resolved',
							output: openPlan,
						},
						{
							type: 'tool-call',
							toolCallId: 'tc-2',
							toolName: 'web_search',
							input: { query: 'news update December 4 2026' },
							state: 'resolved',
							output: { results: [] },
						},
						{
							type: 'tool-call',
							toolCallId: 'tc-3',
							toolName: 'close_plan',
							input: { planId: PLAN_ID },
							state: 'resolved',
							output: closedPlan,
						},
					],
				},
				{
					id: 'exec-1:reply',
					role: 'assistant',
					executionId: 'exec-1',
					executionStatus: 'success',
					content: [{ type: 'text', text: TASK_SUMMARY_REPLY }],
				},
			];

			await openAgentChatThread(n8n, api, setupRequirements, messages);

			const userMessage = n8n.instanceAi.agentChatMessages.getUserMessageText(USER_PROMPT);
			const toolCallsToggle = n8n.instanceAi.agentChatMessages.getToolCallsToggle('3 tool calls');
			const toolCallsLabel =
				n8n.instanceAi.agentChatMessages.getToolCallsToggleLabel('3 tool calls');
			const taskSummary = n8n.instanceAi.agentChatMessages.getTaskSummary();
			const assistantReply =
				n8n.instanceAi.agentChatMessages.getTaskSummaryReplyText(TASK_SUMMARY_REPLY);

			await expect(userMessage).toBeVisible();
			await expect(toolCallsToggle).toBeVisible();
			await expect(taskSummary).toBeVisible();
			await expect(assistantReply).toBeVisible();

			await toolCallsToggle.click();
			const toolStepLabel = n8n.instanceAi.agentChatMessages.getToolCallStepLabel('Create plan');
			await expect(toolStepLabel).toBeVisible();
			await expect(
				n8n.instanceAi.agentChatMessages.getToolCallStepLabel('Close plan'),
			).toBeVisible();

			const userFontSize = await getFontSizePx(userMessage);
			const toolToggleFontSize = await getFontSizePx(toolCallsLabel);
			const toolStepFontSize = await getFontSizePx(toolStepLabel);
			const taskSummaryFontSize = await getFontSizePx(taskSummary);
			const replyFontSize = await getFontSizePx(assistantReply);

			// Confirm the wide-column container query (>= 55ch) is active (16px instead of 14px).
			expect(userFontSize).toBeGreaterThan(14);
			expect
				.soft(
					replyFontSize,
					'Assistant reply must not use a smaller font than the tool calls disclosure',
				)
				.toBeGreaterThanOrEqual(toolToggleFontSize);
			expect
				.soft(
					replyFontSize,
					'Assistant reply must not use a smaller font than expanded tool call items',
				)
				.toBeGreaterThanOrEqual(toolStepFontSize);
			expect
				.soft(replyFontSize, 'Assistant reply must match the user message font size')
				.toBe(userFontSize);
			expect
				.soft(taskSummaryFontSize, 'Task summary container must inherit the chat message font size')
				.toBe(userFontSize);
		});
	},
);
