import { AGENT_BUILDER_STANDALONE_KEY } from '../components/agentBuilderInjectionKeys';
/* eslint-disable import-x/no-extraneous-dependencies, @typescript-eslint/no-unsafe-assignment -- test-only patterns */
import { describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import type { AgentConfigValidationIssue } from '@n8n/api-types';

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: { count?: number } }) =>
			typeof options?.interpolate?.count === 'number' ? `${key}:${options.interpolate.count}` : key,
	}),
}));

vi.mock('../utils/workflowToolTriggers', () => ({
	workflowToolTriggerLabel: () => 'When chat message received',
}));

vi.mock('@n8n/design-system', () => ({
	N8nTooltip: {
		name: 'N8nTooltip',
		template:
			'<span data-testid="stub-tooltip" :data-disabled="disabled" :data-content="content"><slot /><span data-testid="stub-tooltip-content"><slot name="content" /></span></span>',
		props: ['disabled', 'content', 'contentClass'],
	},
}));

import AgentValidationTooltip from '../components/AgentValidationTooltip.vue';

function mountTooltip(props: {
	action: 'publish' | 'preview';
	issues?: AgentConfigValidationIssue[];
	disabled?: boolean;
	fallback?: string;
}) {
	return mount(AgentValidationTooltip, {
		global: { provide: { [AGENT_BUILDER_STANDALONE_KEY as symbol]: true } },
		props: {
			disabled: false,
			fallback: 'agents.builder.preview.disabledTooltip',
			issues: [],
			...props,
		},
		slots: {
			default: '<button data-testid="trigger">Trigger</button>',
		},
	});
}

describe('AgentValidationTooltip', () => {
	it('keeps the master tooltip content outside the standalone Agents UI', () => {
		const wrapper = mount(AgentValidationTooltip, {
			props: {
				disabled: false,
				fallback: 'Cannot test yet',
				action: 'preview',
				issues: [{ code: 'missing_required', path: 'instructions', capability: { kind: 'agent' } }],
			},
		});
		expect(wrapper.text()).toContain(
			'agents.builder.preview.issue.agent.instructions.missingRequired',
		);
		expect(wrapper.find('ul').exists()).toBe(false);
		expect(wrapper.text()).not.toContain('agents.validationTooltip.add');
	});

	it('lists missing instructions under one Add heading', () => {
		const wrapper = mountTooltip({
			action: 'preview',
			issues: [{ code: 'missing_required', path: 'instructions', capability: { kind: 'agent' } }],
		});

		const content = wrapper.get('[data-testid="stub-tooltip-content"]');

		expect(content.text()).toContain('agents.builder.preview.disabledTooltip');
		expect(content.text()).toContain('agents.chat.misconfigured.missing.instructions');
		expect(content.text()).not.toContain('agents.chat.misconfigured.missing.instructions:');
		expect(wrapper.findAll('li')).toHaveLength(1);
	});

	it('groups missing setup fields and other blockers into separate bullet lists', () => {
		const wrapper = mountTooltip({
			action: 'preview',
			issues: [
				{ code: 'missing_required', path: 'instructions', capability: { kind: 'agent' } },
				{ code: 'missing_required', path: 'instructions', capability: { kind: 'agent' } },
				{ code: 'missing_required', path: 'model', capability: { kind: 'agent' } },
				{ code: 'invalid_credential', path: 'credential', capability: { kind: 'agent' } },
			],
		});
		const content = wrapper.get('[data-testid="stub-tooltip-content"]');
		expect(content.text()).toContain('agents.builder.preview.disabledTooltip');
		expect(content.text()).toContain('agents.validationTooltip.add');
		expect(content.text()).toContain('agents.validationTooltip.fix');
		const lists = content.findAll('ul');
		expect(lists).toHaveLength(2);
		expect(lists[0].findAll('li').map((item) => item.text())).toEqual([
			'agents.chat.misconfigured.missing.instructions',
			'agents.chat.misconfigured.missing.model',
		]);
		expect(lists[1].findAll('li').map((item) => item.text())).toEqual([
			'agents.builder.preview.issue.agent.credential.invalidCredential',
		]);
	});

	it.each(['Wait for the Assistant to finish working', 'No permission to test'])(
		'keeps the status warning without setup headings: %s',
		(fallback) => {
			const wrapper = mountTooltip({ action: 'preview', fallback });
			expect(wrapper.get('[data-testid="stub-tooltip-content"]').text()).toBe(fallback);
			expect(wrapper.find('ul').exists()).toBe(false);
		},
	);

	it('filters out preview-excluded issues', () => {
		const wrapper = mountTooltip({
			action: 'preview',
			issues: [
				{ code: 'missing_required', path: 'instructions', capability: { kind: 'agent' } },
				{
					code: 'missing_credential',
					path: 'integrations.0.credentialId',
					capability: { kind: 'channel' },
				},
				{
					code: 'invalid_value',
					path: 'tasks.0',
					capability: { kind: 'task', id: 'task-1', index: 0 },
				},
				{
					code: 'incompatible_reference',
					path: 'tools.0.workflowId',
					capability: { kind: 'tool', toolType: 'workflow', id: 'Draft Flow', index: 0 },
					reason: 'not_published',
				},
				{
					code: 'invalid_value',
					path: 'tools.0.node.nodeParameters.url',
					capability: { kind: 'tool', toolType: 'node', id: 'http_request', index: 0 },
				},
				{
					code: 'invalid_value',
					path: 'tools.1.node.nodeParameters.baseUrl',
					capability: { kind: 'tool', toolType: 'node', id: 'http_request_v46', index: 1 },
				},
			],
		});

		const content = wrapper.get('[data-testid="stub-tooltip-content"]').text();

		expect(content).toContain('agents.chat.misconfigured.missing.instructions');
		expect(content).not.toContain(
			'agents.builder.preview.issue.tool.workflow.incompatibleReference',
		);
		expect(content).not.toContain('agents.builder.validation.issue.httpRequestUrlFromAi');
		expect(content).not.toContain('agents.builder.tasks.title');
		expect(content).not.toContain('agents.builder.triggers.title');
	});

	it('uses reason-specific preview copy for workflow incompatibilities', () => {
		const wrapper = mountTooltip({
			action: 'preview',
			issues: [
				{
					code: 'incompatible_reference',
					path: 'tools.0.workflow',
					capability: { kind: 'tool', toolType: 'workflow', id: 'Has Wait', index: 0 },
					reason: 'incompatible_nodes',
				},
				{
					code: 'incompatible_reference',
					path: 'tools.1.workflow',
					capability: { kind: 'tool', toolType: 'workflow', id: 'No Trigger', index: 1 },
					reason: 'no_supported_trigger',
				},
			],
		});

		const content = wrapper.get('[data-testid="stub-tooltip-content"]').text();

		expect(content).toContain('agents.builder.preview.issue.tool.workflow.incompatibleNodes');
		expect(content).toContain('agents.builder.preview.issue.tool.workflow.noSupportedTrigger');
	});

	it('falls back to the generic resolver for unknown preview issue combinations', () => {
		const wrapper = mountTooltip({
			action: 'preview',
			issues: [{ code: 'missing_required', path: 'futureField', capability: { kind: 'agent' } }],
		});

		expect(wrapper.get('[data-testid="stub-tooltip-content"]').text()).toContain(
			'agents.chat.misconfigured.missing.agent: agents.builder.validation.issue.missingRequired',
		);
	});

	it('renders publish-specific copy without capability-prefixed bullets', () => {
		const wrapper = mountTooltip({
			action: 'publish',
			issues: [{ code: 'missing_required', path: 'instructions', capability: { kind: 'agent' } }],
			fallback: 'agents.publish.button.invalidConfigTooltip',
		});

		const content = wrapper.get('[data-testid="stub-tooltip-content"]').text();

		expect(content).toContain('agents.publish.button.invalidConfigTooltip');
		expect(content).toContain('agents.publish.issue.agent.instructions.missingRequired');
		expect(content).not.toContain('agents.chat.misconfigured.missing.instructions:');
		expect(wrapper.findAll('li')).toHaveLength(0);
	});

	it('uses publish-specific copy for publish-only workflow validation issues', () => {
		const wrapper = mountTooltip({
			action: 'publish',
			issues: [
				{
					code: 'incompatible_reference',
					path: 'tools.0.workflowId',
					capability: { kind: 'tool', toolType: 'workflow', id: 'Draft Flow', index: 0 },
					reason: 'not_published',
				},
			],
			fallback: 'agents.publish.button.invalidConfigTooltip',
		});

		expect(wrapper.get('[data-testid="stub-tooltip-content"]').text()).toContain(
			'agents.publish.issue.tool.workflow.notPublished',
		);
	});

	const skillWorkflowIssues: AgentConfigValidationIssue[] = [
		{
			code: 'missing_reference',
			path: 'skills.skill-1.workflows.wf-1',
			capability: { kind: 'tool', toolType: 'workflow', id: 'Send report' },
		},
		{
			code: 'incompatible_reference',
			path: 'skills.skill-1.workflows.wf-2',
			capability: { kind: 'tool', toolType: 'workflow', id: 'Notify' },
			reason: 'not_published',
		},
		{
			code: 'incompatible_reference',
			path: 'skills.skill-1.workflows.wf-3',
			capability: { kind: 'tool', toolType: 'workflow', id: 'Archive' },
			reason: 'not_in_project',
		},
	];

	it('does not list workflows that a skill mentions as preview blockers', () => {
		const wrapper = mountTooltip({
			action: 'preview',
			issues: [
				{ code: 'missing_required', path: 'instructions', capability: { kind: 'agent' } },
				...skillWorkflowIssues,
			],
		});

		const content = wrapper.get('[data-testid="stub-tooltip-content"]').text();

		expect(content).toContain('agents.chat.misconfigured.missing.instructions');
		expect(content).not.toContain('agents.builder.preview.issue.tool.workflow');
		expect(content).not.toContain('agents.builder.validation.issue');
	});

	it('lists workflows that a skill mentions as publish blockers, with skill copy', () => {
		const wrapper = mountTooltip({
			action: 'publish',
			issues: skillWorkflowIssues,
			fallback: 'agents.publish.button.invalidConfigTooltip',
		});

		const content = wrapper.get('[data-testid="stub-tooltip-content"]').text();

		expect(content).toContain('agents.builder.validation.issue.skillWorkflow.missingReference');
		expect(content).not.toContain('agents.publish.issue.tool.workflow.missingReference');
		expect(content).toContain('agents.publish.issue.tool.workflow.notPublished');
		expect(content).toContain('agents.publish.issue.tool.workflow.notInProject');
		expect(content).not.toContain('agents.publish.issue.tool.workflow.incompatibleReference');
	});

	it('attributes a dangling tool guardrail ref to the guardrail capability', () => {
		const wrapper = mountTooltip({
			action: 'publish',
			issues: [
				{
					code: 'invalid_value',
					path: 'config.guardrails.tools.0.tools.0',
					capability: { kind: 'guardrail', id: 'guard_1' },
				},
			],
			fallback: 'agents.publish.button.invalidConfigTooltip',
		});

		expect(wrapper.get('[data-testid="stub-tooltip-content"]').text()).toContain(
			'agents.publish.issue.guardrail.invalidValue',
		);
	});

	it('shows at most five preview messages and adds a hidden-count label', () => {
		const wrapper = mountTooltip({
			action: 'preview',
			issues: [
				{ code: 'missing_required', path: 'instructions', capability: { kind: 'agent' } },
				{ code: 'missing_required', path: 'model', capability: { kind: 'agent' } },
				{ code: 'missing_credential', path: 'credential', capability: { kind: 'agent' } },
				{
					code: 'missing_reference',
					path: 'skill:ghost',
					capability: { kind: 'skill', id: 'ghost' },
				},
				{
					code: 'missing_reference',
					path: 'subAgents.agents.0.agentId',
					capability: { kind: 'subAgent', id: 'sub-1', index: 0 },
				},
				{
					code: 'missing_credential',
					path: 'mcpServers.0.credential',
					capability: { kind: 'mcpServer', id: 'github', index: 0 },
				},
			],
		});

		const content = wrapper.get('[data-testid="stub-tooltip-content"]').text();

		expect(content).toContain('agents.chat.misconfigured.missing.instructions');
		expect(content).toContain('agents.chat.misconfigured.missing.model');
		expect(content).toContain('agents.chat.misconfigured.missing.credential');
		expect(content).toContain('agents.builder.preview.issue.skill.missingReference');
		expect(content).toContain('agents.builder.preview.issue.subAgent.missingReference');
		expect(content).not.toContain('agents.builder.preview.issue.mcpServer.missingCredential');
		expect(content).toContain('agents.validationTooltip.more:1');
	});

	it('shows at most five publish messages and adds a hidden-count label', () => {
		const wrapper = mountTooltip({
			action: 'publish',
			fallback: 'agents.publish.button.invalidConfigTooltip',
			issues: [
				{ code: 'missing_required', path: 'instructions', capability: { kind: 'agent' } },
				{ code: 'missing_required', path: 'model', capability: { kind: 'agent' } },
				{ code: 'missing_credential', path: 'credential', capability: { kind: 'agent' } },
				{
					code: 'missing_credential',
					path: 'integrations.0.credentialId',
					capability: { kind: 'channel', id: 'slack', index: 0 },
				},
				{
					code: 'invalid_value',
					path: 'tasks.0',
					capability: { kind: 'task', id: 'task-1', index: 0 },
				},
				{
					code: 'incompatible_reference',
					path: 'tools.0.workflowId',
					capability: { kind: 'tool', toolType: 'workflow', id: 'Draft Flow', index: 0 },
					reason: 'not_published',
				},
				{
					code: 'missing_credential',
					path: 'mcpServers.0.credential',
					capability: { kind: 'mcpServer', id: 'github', index: 0 },
				},
			],
		});

		const content = wrapper.get('[data-testid="stub-tooltip-content"]').text();

		expect(content).toContain('agents.publish.issue.agent.instructions.missingRequired');
		expect(content).toContain('agents.publish.issue.agent.model.missingRequired');
		expect(content).toContain('agents.publish.issue.agent.credential.missingCredential');
		expect(content).toContain('agents.publish.issue.channel.missingCredential');
		expect(content).toContain('agents.publish.issue.task.invalidValue');
		expect(content).not.toContain('agents.publish.issue.tool.workflow.notPublished');
		expect(content).not.toContain('agents.publish.issue.mcpServer.missingCredential');
		expect(content).toContain('agents.validationTooltip.more:2');
	});

	it('computes the hidden count after deduping rendered messages', () => {
		const wrapper = mountTooltip({
			action: 'preview',
			issues: [
				{ code: 'missing_required', path: 'instructions', capability: { kind: 'agent' } },
				{ code: 'missing_required', path: 'instructions', capability: { kind: 'agent' } },
				{ code: 'missing_required', path: 'model', capability: { kind: 'agent' } },
				{ code: 'missing_credential', path: 'credential', capability: { kind: 'agent' } },
				{
					code: 'missing_reference',
					path: 'skill:ghost',
					capability: { kind: 'skill', id: 'ghost' },
				},
				{
					code: 'missing_reference',
					path: 'subAgents.agents.0.agentId',
					capability: { kind: 'subAgent', id: 'sub-1', index: 0 },
				},
				{
					code: 'missing_credential',
					path: 'mcpServers.0.credential',
					capability: { kind: 'mcpServer', id: 'github', index: 0 },
				},
			],
		});

		const content = wrapper.get('[data-testid="stub-tooltip-content"]').text();

		expect(content).toContain('agents.validationTooltip.more:1');
		expect(content).not.toContain('agents.builder.preview.issue.mcpServer.missingCredential');
	});

	it('does not show the overflow label when exactly five messages are visible', () => {
		const wrapper = mountTooltip({
			action: 'preview',
			issues: [
				{ code: 'missing_required', path: 'instructions', capability: { kind: 'agent' } },
				{ code: 'missing_required', path: 'model', capability: { kind: 'agent' } },
				{ code: 'missing_credential', path: 'credential', capability: { kind: 'agent' } },
				{
					code: 'missing_reference',
					path: 'skill:ghost',
					capability: { kind: 'skill', id: 'ghost' },
				},
				{
					code: 'missing_reference',
					path: 'subAgents.agents.0.agentId',
					capability: { kind: 'subAgent', id: 'sub-1', index: 0 },
				},
			],
		});

		expect(wrapper.get('[data-testid="stub-tooltip-content"]').text()).not.toContain(
			'agents.validationTooltip.more',
		);
	});
});

describe('AgentValidationTooltip — community model node not installed', () => {
	const notInstalledIssue: AgentConfigValidationIssue = {
		code: 'incompatible_credential',
		path: 'credential',
		capability: { kind: 'agent' },
		reason: 'chat_model_node_not_installed',
	};

	it.each([
		['publish', 'agents.publish.issue.agent.credential.chatModelNodeNotInstalled'],
		['preview', 'agents.builder.preview.issue.agent.credential.chatModelNodeNotInstalled'],
	] as const)('tells the user to install the node in the %s copy', (action, key) => {
		const wrapper = mountTooltip({ action, issues: [notInstalledIssue] });

		expect(
			wrapper.get('[data-testid="stub-tooltip-content"]').text(),
			'the copy names the missing node, not a credential type mismatch',
		).toContain(key);
	});
});

describe('AgentValidationTooltip — restricted node types', () => {
	const toolIssue = (reason?: string): AgentConfigValidationIssue => ({
		code: 'restricted_node_type',
		path: 'tools.1.node.nodeType',
		capability: { kind: 'tool', toolType: 'node', id: 'query_database', index: 1 },
		restriction: { nodeType: 'n8n-nodes-base.postgresTool', scope: 'instance' },
		...(reason === undefined ? {} : { reason }),
	});

	const mcpIssue: AgentConfigValidationIssue = {
		code: 'restricted_node_type',
		path: 'mcpServers.0',
		capability: { kind: 'mcpServer', id: 'Docs', index: 0 },
		restriction: { nodeType: '@n8n/n8n-nodes-langchain.mcpClientTool', scope: 'project' },
	};

	// The chip names the scope, so the tooltip copy stays the same whatever level denied the type.
	it.each([
		['publish', 'agents.publish.issue.restrictedNodeType'],
		['preview', 'agents.builder.preview.issue.restrictedNodeType'],
	] as const)('names a restricted tool in the %s copy', (action, key) => {
		const wrapper = mountTooltip({ action, issues: [toolIssue()] });

		expect(wrapper.get('[data-testid="stub-tooltip-content"]').text()).toContain(key);
	});

	it.each([
		['publish', 'agents.publish.issue.restrictedNodeType'],
		['preview', 'agents.builder.preview.issue.restrictedNodeType'],
	] as const)('names a restricted MCP server in the %s copy', (action, key) => {
		const wrapper = mountTooltip({ action, issues: [mcpIssue] });

		expect(wrapper.get('[data-testid="stub-tooltip-content"]').text()).toContain(key);
	});

	it.each([
		['publish', 'agents.publish.issue.restrictedByInlineTool'],
		['preview', 'agents.builder.preview.issue.restrictedByInlineTool'],
	] as const)(
		'tells the user to open the tool when only its inline agent is denied (%s)',
		(action, key) => {
			const wrapper = mountTooltip({ action, issues: [toolIssue('restricted_by_inline_tool')] });

			expect(wrapper.get('[data-testid="stub-tooltip-content"]').text()).toContain(key);
		},
	);

	it('keeps the restriction in the preview list, which excludes only channel and task issues', () => {
		const wrapper = mountTooltip({
			action: 'preview',
			issues: [toolIssue()],
		});

		expect(wrapper.get('[data-testid="stub-tooltip-content"]').text()).toContain(
			'agents.builder.preview.issue.restrictedNodeType',
		);
	});
});

it('describes a decision trigger without exposing its configuration ID', () => {
	const wrapper = mountTooltip({
		action: 'publish',
		issues: [
			{
				code: 'incompatible_reference',
				path: 'hitlConfigurations.0.workflowId',
				capability: { kind: 'humanReview', id: 'review_internal', index: 0 },
				reason: 'no_decision_trigger',
			},
		],
	});
	expect(wrapper.text()).toContain('agents.hitl.title');
	expect(wrapper.text()).toContain('agents.hitl.validation.noDecisionTrigger');
	expect(wrapper.text()).not.toContain('review_internal');
});
