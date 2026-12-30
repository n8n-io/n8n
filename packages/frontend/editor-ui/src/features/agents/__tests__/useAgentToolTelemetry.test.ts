import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

import { useAgentToolTelemetry } from '../composables/useAgentToolTelemetry';
import type { AgentJsonToolRef } from '../types';

const trackMock = vi.fn();

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackMock }),
}));

function nodeRef(
	overrides: Partial<Extract<AgentJsonToolRef, { type: 'node' }>['node']> = {},
): Extract<AgentJsonToolRef, { type: 'node' }> {
	return {
		type: 'node',
		name: 'Slack',
		requireApproval: false,
		node: {
			nodeType: 'n8n-nodes-base.slack',
			nodeTypeVersion: 1,
			nodeParameters: {},
			...overrides,
		},
	};
}

describe('useAgentToolTelemetry', () => {
	beforeEach(() => {
		trackMock.mockReset();
	});

	it('reports the Gateway credits card as the source', () => {
		const t = useAgentToolTelemetry('agent-1');
		t.trackAddStarted('gateway_action', 'gateway_credits_card');

		expect(trackMock).toHaveBeenCalledWith(TELEMETRY_EVENT.AGENTS.USER_STARTED_ADDING_AGENT_TOOL, {
			tool_type: 'gateway_action',
			source: 'gateway_credits_card',
			agent_id: 'agent-1',
		});
	});

	it('fires "User started adding agent tool" with tool_type and source: manual', () => {
		const t = useAgentToolTelemetry('agent-42');
		t.trackAddStarted('node');

		expect(trackMock).toHaveBeenCalledWith(TELEMETRY_EVENT.AGENTS.USER_STARTED_ADDING_AGENT_TOOL, {
			tool_type: 'node',
			source: 'manual',
			agent_id: 'agent-42',
		});
	});

	it('fires "User edited agent tool" with identity props', () => {
		const t = useAgentToolTelemetry('agent-42');
		t.trackEdited(nodeRef());

		expect(trackMock).toHaveBeenCalledWith(TELEMETRY_EVENT.AGENTS.USER_EDITED_AGENT_TOOL, {
			tool_type: 'node',
			node_type: 'n8n-nodes-base.slack',
			agent_id: 'agent-42',
		});
	});

	it('omits workflow names from edited tool events', () => {
		useAgentToolTelemetry('agent-42').trackEdited({
			type: 'workflow',
			name: 'Private tool name',
			workflow: 'Private workflow name',
		});

		expect(trackMock).toHaveBeenCalledWith(TELEMETRY_EVENT.AGENTS.USER_EDITED_AGENT_TOOL, {
			tool_type: 'workflow',
			agent_id: 'agent-42',
		});
	});

	it('omits agent_id when not provided', () => {
		const t = useAgentToolTelemetry();
		t.trackAddStarted('node');

		expect(trackMock).toHaveBeenCalledWith(TELEMETRY_EVENT.AGENTS.USER_STARTED_ADDING_AGENT_TOOL, {
			tool_type: 'node',
			source: 'manual',
		});
	});

	it('fires "User created guardrail check workflow" with the workflow and agent', () => {
		useAgentToolTelemetry('agent-42').trackGuardrailCheckWorkflowCreated('wf-new');

		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.AGENTS.USER_CREATED_GUARDRAIL_CHECK_WORKFLOW,
			{ workflow_id: 'wf-new', agent_id: 'agent-42' },
		);
	});
});
