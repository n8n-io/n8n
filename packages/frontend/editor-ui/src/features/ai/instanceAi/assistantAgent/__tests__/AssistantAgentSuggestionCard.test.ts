import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { screen } from '@testing-library/vue';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

import { createComponentRenderer } from '@/__tests__/render';
import { consumeAgentPreviewHandoff } from '@/features/agents/utils/agentPreviewHandoff';
import { TOOL_CALL_STATE } from '@/features/ai/shared/agentsChat/constants';
import type { ToolCall } from '@/features/ai/shared/agentsChat/types';

import { ASSISTANT_AGENT_PROJECT_ID } from '../assistantAgentThreads';
import {
	ASSISTANT_AGENT_HOST_SEND,
	assistantAgentSuggestionExtension,
	getAgentSuggestion,
} from '../assistantAgentSuggestion';
import AssistantAgentSuggestionCard from '../AssistantAgentSuggestionCard.vue';

const track = vi.hoisted(() => vi.fn());
vi.mock('@n8n/composables/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

const push = vi.hoisted(() => vi.fn());
vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({ push }),
}));

const canExecute = vi.hoisted(() => ({ value: true }));
vi.mock('@/features/agents/composables/useAgentPermissions', () => ({
	useAgentPermissions: () => ({ canExecute }),
}));

vi.mock('@n8n/i18n', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/i18n')>()),
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, string> }) =>
			`${key}${options?.interpolate ? JSON.stringify(options.interpolate) : ''}`,
	}),
}));

const toolCall: ToolCall = {
	tool: 'suggest-agent-handoff',
	toolCallId: 'tc-1',
	input: { agentId: 'agent-1', message: 'Reply to the ticket' },
	output: {
		suggested: true,
		agentId: 'agent-1',
		agentName: 'Support Agent',
		message: 'Reply to the ticket',
	},
	state: TOOL_CALL_STATE.DONE,
};

function render(options: { hostSend?: ReturnType<typeof vi.fn> } = {}) {
	return createComponentRenderer(AssistantAgentSuggestionCard, {
		pinia: createTestingPinia(),
		global: {
			provide: {
				[ASSISTANT_AGENT_PROJECT_ID as symbol]: 'project-1',
				...(options.hostSend ? { [ASSISTANT_AGENT_HOST_SEND as symbol]: options.hostSend } : {}),
			},
		},
	})({ props: { toolCall } });
}

describe('AssistantAgentSuggestionCard', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		sessionStorage.clear();
		canExecute.value = true;
	});

	it('sends the message to the preview chat of the agent', async () => {
		render({ hostSend: vi.fn() });
		expect(track).toHaveBeenCalledWith(TELEMETRY_EVENT.AGENTS.ASSISTANT_SUGGESTED_AGENT_HANDOVER, {
			agent_id: 'agent-1',
		});

		await userEvent.click(screen.getByRole('button', { name: /agentSuggestion\.send/ }));

		expect(consumeAgentPreviewHandoff('project-1', 'agent-1')).toBe('Reply to the ticket');
		expect(push).toHaveBeenCalledWith({
			name: 'AgentBuilderView',
			params: { projectId: 'project-1', agentId: 'agent-1' },
			query: { openPreview: 'true', newSession: 'true' },
		});
		expect(track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.AGENTS.USER_RESPONDED_TO_ASSISTANT_AGENT_SUGGESTION,
			{ agent_id: 'agent-1', action: 'send_to_agent' },
		);
		expect(screen.queryByRole('button', { name: /agentSuggestion\.send/ })).toBeNull();
	});

	it('keeps the work here when the user declines, and tells the Assistant', async () => {
		const hostSend = vi.fn();
		render({ hostSend });

		await userEvent.click(screen.getByRole('button', { name: /handleHere/ }));

		expect(push).not.toHaveBeenCalled();
		expect(hostSend).toHaveBeenCalledWith({
			text: 'instanceAi.assistantAgent.agentSuggestion.declinedMessage',
			prefillType: 'handoff_agent_suggestion_declined',
		});
		expect(track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.AGENTS.USER_RESPONDED_TO_ASSISTANT_AGENT_SUGGESTION,
			{ agent_id: 'agent-1', action: 'handle_here' },
		);
	});

	it('offers no button to a user without execute access, and says why', () => {
		canExecute.value = false;
		render({ hostSend: vi.fn() });

		expect(screen.queryByRole('button')).toBeNull();
		expect(screen.getByText(/agentSuggestion\.noAccess/)).toBeInTheDocument();
		expect(consumeAgentPreviewHandoff('project-1', 'agent-1')).toBeUndefined();
	});

	it('shows only the extension match for a suggestion the tool accepted', () => {
		expect(assistantAgentSuggestionExtension.matchToolResult?.(toolCall)).toBe(true);
		const refused: ToolCall = { ...toolCall, output: { suggested: false, error: 'No Agent' } };
		expect(assistantAgentSuggestionExtension.matchToolResult?.(refused)).toBe(false);
		expect(getAgentSuggestion({ ...toolCall, tool: 'other' })).toBeUndefined();
	});
});
