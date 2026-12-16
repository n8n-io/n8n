import { ResponseError } from '@n8n/rest-api-client/utils';
import { createTestingPinia } from '@pinia/testing';
import { configure, fireEvent, screen, waitFor, within } from '@testing-library/vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, nextTick, ref, type PropType } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';
import type { AgentTestRunCommitResult } from '@/features/agents/composables/useAgentApi';
import type { ToolCall } from '@/features/ai/shared/agentsChat/types';

import AgentHeldActionsTray from '../components/chatMode/AgentHeldActionsTray.vue';
import AgentTestChatSentStatus from '@/features/agents/components/chatMode/AgentTestChatSentStatus.vue';
import AgentRunHeldActionsModal from '../components/chatMode/AgentRunHeldActionsModal.vue';
import AgentTestRunEmptyState from '../components/chatMode/AgentTestRunEmptyState.vue';
import {
	extractHeldActions,
	formatCommitTime,
	heldActionRowLabel,
	heldActionTarget,
	heldActionTitle,
	isHeldWriteToolCall,
	type AgentHeldAction,
} from '@/features/agents/components/chatMode/heldActions';
import {
	mergeCommitResponses,
	useAgentHeldActions,
} from '@/features/agents/components/chatMode/useAgentHeldActions';
import { TOOL_CALL_STATE } from '../constants';
import { AgentModalTestStub } from './utils/AgentModalTestStub';

configure({ testIdAttribute: 'data-testid' });

const commitAgentTestRunActionsMock = vi.fn();
const trackHeldActionsShownMock = vi.fn();
const trackOpenedHeldActionPreviewMock = vi.fn();
const trackClickedRunHeldActionsMock = vi.fn();

vi.mock('../composables/useAgentTelemetry', () => ({
	useAgentTelemetry: () => ({
		trackHeldActionsShown: trackHeldActionsShownMock,
		trackOpenedHeldActionPreview: trackOpenedHeldActionPreviewMock,
		trackClickedRunHeldActions: trackClickedRunHeldActionsMock,
	}),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: 'http://localhost:5678' } }),
}));

vi.mock('../composables/useAgentApi', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../composables/useAgentApi')>();
	return {
		...actual,
		commitAgentTestRunActions: (...args: unknown[]) => commitAgentTestRunActionsMock(...args),
	};
});

const sampleActions: AgentHeldAction[] = [
	{
		actionId: 'call-1',
		toolName: 'slack__post_message',
		appName: 'Slack',
		actionLabel: 'Post message',
		target: '#ops',
		input: { channel: '#ops', text: 'Deployment finished' },
		icon: 'message-square',
	},
	{
		actionId: 'call-2',
		toolName: 'linear__create_issue',
		appName: 'Linear',
		actionLabel: 'Create issue',
		target: 'ENG-123',
		input: { identifier: 'ENG-123', title: 'Follow up on release' },
		icon: 'check-square',
	},
];

/** A simulated tool call that the backend holds as a write. */
function heldCall(tool: string, input: Record<string, unknown>, toolCallId = 'call-1'): ToolCall {
	return {
		tool,
		toolCallId,
		input,
		state: TOOL_CALL_STATE.DONE,
		simulation: { route: 'simulated', reason: 'served_from_world', evidence: ['world_write'] },
	};
}

describe('heldActions helpers', () => {
	it('selects only simulated tool calls with world_write evidence', () => {
		const calls: ToolCall[] = [
			{
				tool: 'linear__get_issue',
				toolCallId: 'read-1',
				state: TOOL_CALL_STATE.DONE,
				simulation: { route: 'simulated', reason: 'served_from_world', evidence: ['real_read'] },
			},
			{
				tool: 'slack__post_message',
				toolCallId: 'write-1',
				input: { channel: '#support', text: 'Hello' },
				state: TOOL_CALL_STATE.DONE,
				simulation: { route: 'simulated', reason: 'served_from_world', evidence: ['world_write'] },
			},
			{
				tool: 'custom__webhook',
				toolCallId: 'blocked-1',
				state: TOOL_CALL_STATE.DONE,
				simulation: { route: 'blocked', reason: 'not_simulatable' },
			},
		];

		expect(isHeldWriteToolCall(calls[0])).toBe(false);
		expect(isHeldWriteToolCall(calls[1])).toBe(true);
		expect(isHeldWriteToolCall(calls[2])).toBe(false);

		const held = extractHeldActions(calls);
		expect(held).toHaveLength(1);
		expect(held[0]).toMatchObject({
			actionId: 'write-1',
			toolName: 'slack__post_message',
			appName: 'Slack',
			actionLabel: 'Post message',
			target: '#support',
			icon: 'message-square',
			nodeType: 'n8n-nodes-base.slack',
		});
	});

	it('does not hold a write whose tool call failed', () => {
		// The backend keeps the evidence of a call that threw, but holds no action for it.
		const failed: ToolCall = {
			tool: 'slack__post_message',
			toolCallId: 'write-failed',
			state: TOOL_CALL_STATE.ERROR,
			output: 'channel_not_found',
			simulation: { route: 'simulated', reason: 'served_from_world', evidence: ['world_write'] },
		};

		expect(isHeldWriteToolCall(failed)).toBe(false);
		expect(extractHeldActions([failed])).toEqual([]);
	});

	it('keeps the verb of a tool name that starts with a verb', () => {
		const [held] = extractHeldActions([
			{
				tool: 'edit_message',
				toolCallId: 'write-1',
				state: TOOL_CALL_STATE.DONE,
				simulation: { route: 'simulated', reason: 'served_from_world', evidence: ['world_write'] },
			},
		]);

		expect(held.actionLabel).toBe('Edit message');
	});

	it.each(['mcp_linear_create_issue', 'mcp__linear__create_issue'])(
		'reads the server of the MCP tool %s as its app',
		(tool) => {
			const [held] = extractHeldActions([
				{
					tool,
					toolCallId: 'write-mcp',
					state: TOOL_CALL_STATE.DONE,
					simulation: {
						route: 'simulated',
						reason: 'served_from_world',
						evidence: ['world_write'],
					},
				},
			]);

			expect(held.appName).toBe('Linear');
			expect(held.actionLabel).toBe('Create issue');
			expect(held.toolName).toBe(tool);
		},
	);

	it.each([
		['microsoft_teams_send_message', 'Microsoft Teams', 'Send message'],
		['microsoft_outlook_send_email', 'Outlook', 'Send email'],
		['google_sheets_append_row', 'Google Sheets', 'Append row'],
		['google_calendar_create_event', 'Google Calendar', 'Create event'],
		['google_drive_upload_file', 'Google Drive', 'Upload file'],
		['mcp_microsoft_teams_send_message', 'Microsoft Teams', 'Send message'],
	])('drops the whole app name of %s from its action', (tool, appName, actionLabel) => {
		const [held] = extractHeldActions([heldCall(tool, {})]);

		expect(held.appName).toBe(appName);
		expect(held.actionLabel).toBe(actionLabel);
		expect(heldActionRowLabel(held)).toBe(`${appName}: ${actionLabel}`);
	});

	it.each([
		['hubspot_contact_create', 'HubSpot', 'Create contact'],
		['notion_page_archive', 'Notion', 'Archive page'],
		['hubspot_deal_update_stage', 'HubSpot', 'Update deal stage'],
		['microsoft_teams_channel_create', 'Microsoft Teams', 'Create channel'],
	])('keeps the object word of %s after the verb', (tool, appName, actionLabel) => {
		const [held] = extractHeldActions([heldCall(tool, {})]);

		expect(held.appName).toBe(appName);
		expect(held.actionLabel).toBe(actionLabel);
	});

	it('reads every word before the verb as the app for an unknown multi-word app', () => {
		const [held] = extractHeldActions([heldCall('zoho_crm_create_lead', {})]);

		expect(held.appName).toBe('Zoho Crm');
		expect(held.actionLabel).toBe('Create lead');
		expect(held.nodeType).toBeUndefined();
	});

	it('keeps the first word as the app when the name has no known verb', () => {
		const [held] = extractHeldActions([heldCall('zoho_crm_lead_upsert', {})]);

		expect(held.appName).toBe('Zoho');
		expect(held.actionLabel).toBe('Crm lead upsert');
	});

	it('formats committedAt timestamps as HH:MM', () => {
		const date = new Date(2026, 10, 20, 9, 5, 0);
		expect(formatCommitTime(date.toISOString())).toBe('09:05');
		expect(formatCommitTime('not-a-date')).toBe('');
	});
});

describe('heldActionTitle', () => {
	function heldFrom(tool: string, input: Record<string, unknown>) {
		const [held] = extractHeldActions([heldCall(tool, input)]);
		return held;
	}

	it.each([
		['linear__update_issue', { issueId: 'BILL-482', priority: 1 }, 'Update issue BILL-482'],
		['github_close_issue', { issueNumber: 42 }, 'Close issue #42'],
		['slack__post_message', { channel: 'support', text: 'On it' }, 'Post message in #support'],
		[
			'slack__post_message',
			{ channel: 'C0BRF4PSMGD', text: 'On it' },
			'Post message in C0BRF4PSMGD',
		],
		[
			'slack__post_message',
			{ channel: { __rl: true, value: 'C0BRF4PSMGD', cachedResultName: '#billing' } },
			'Post message in #billing',
		],
		[
			'discord_send_message',
			{ channelId: '1234567890', content: 'On it' },
			'Send message in 1234567890',
		],
		['gmail_send_email', { to: 'ana@acme.com', subject: 'Refund' }, 'Send email to ana@acme.com'],
		[
			'gmail_send_email',
			{ to: ['ana@acme.com', 'bo@acme.com', 'cy@acme.com'] },
			'Send email to ana@acme.com and 2 more',
		],
		['google_sheets_append_row', { sheetName: 'Refunds', values: ['a'] }, 'Append row in Refunds'],
		[
			'google_sheets_update_row',
			{ sheetName: 'Refunds', rowNumber: 12 },
			'Update row 12 in Refunds',
		],
	])('names %s by its action and target', (tool, input, title) => {
		expect(heldActionTitle(heldFrom(tool, input))).toBe(title);
	});

	it('falls back to the app and verb when the arguments name no target', () => {
		const held = heldFrom('linear__update_issue', { issueId: '2f1c6c9e-uuid', title: 'Hi' });
		expect(heldActionTarget(held.input)).toBeUndefined();
		expect(heldActionTitle(held)).toBe(heldActionRowLabel(held));
		expect(heldActionTitle(held)).toBe('Linear: Update issue');
	});

	it('does not read a phone number as an issue number', () => {
		const held = heldFrom('twilio_send_sms', { number: '15551234567', message: 'Hi' });
		expect(heldActionTarget(held.input)).toBeUndefined();
		expect(heldActionTitle(held)).toBe('Twilio: Send sms');
	});

	it('falls back when the tool name has no verb', () => {
		const held = heldFrom('github', { issueNumber: 7 });
		expect(heldActionTitle(held)).toBe('GitHub');
	});
});

describe('AgentTestRunEmptyState', () => {
	const renderEmptyState = createComponentRenderer(AgentTestRunEmptyState);

	it('renders the safe-testing title, two bullets, and clickable starter chips', async () => {
		const { getByTestId, getAllByTestId, emitted } = renderEmptyState({
			props: {
				agentConfig: { name: 'Support Agent', instructions: '', model: 'openai/gpt-4o' },
				starterPrompts: ['Check open tickets', 'Draft a weekly summary'],
			},
		});

		expect(getByTestId('agent-test-run-empty-title')).toHaveTextContent(
			'Test Support Agent safely',
		);
		expect(getByTestId('agent-test-run-empty-bullets')).toHaveTextContent(
			'Makes up app replies instead of reading your real data',
		);
		expect(getByTestId('agent-test-run-empty-bullets')).toHaveTextContent(
			'Holds every send and change for you to review',
		);

		const chips = getAllByTestId('agent-test-run-starter-chip');
		expect(chips).toHaveLength(2);
		await fireEvent.click(chips[0]);
		expect(emitted('select-prompt')).toEqual([['Check open tickets']]);
	});

	it('falls back to a generic title when the agent has no name', () => {
		const { getByTestId } = renderEmptyState({
			props: { agentConfig: null },
		});

		expect(getByTestId('agent-test-run-empty-title')).toHaveTextContent('Test this agent safely');
	});
});

describe('AgentHeldActionsTray', () => {
	const renderTray = createComponentRenderer(AgentHeldActionsTray, {
		pinia: createTestingPinia(),
		props: { agentId: 'agent-1' },
	});

	beforeEach(() => {
		trackHeldActionsShownMock.mockReset();
		trackOpenedHeldActionPreviewMock.mockReset();
		trackClickedRunHeldActionsMock.mockReset();
	});

	it('shows N actions on hold, expands previews, and emits run-actions', async () => {
		const { getByTestId, getAllByTestId, queryByTestId, emitted } = renderTray({
			props: { actions: sampleActions },
		});

		expect(getByTestId('agent-held-actions-count')).toHaveTextContent('2 actions on hold');
		expect(queryByTestId('agent-held-actions-body')).not.toBeInTheDocument();

		await fireEvent.click(getByTestId('agent-held-actions-toggle'));
		await waitFor(() =>
			expect(getByTestId('agent-held-actions-note')).toHaveTextContent(
				'Nothing was sent or saved.',
			),
		);
		expect(getAllByTestId('agent-held-action-preview')).toHaveLength(2);
		expect(
			getAllByTestId('agent-held-action-preview-toggle').map((row) => row.textContent),
		).toEqual([
			expect.stringContaining('Post message in #ops'),
			expect.stringContaining('Create issue ENG-123'),
		]);

		// Expand first per-app preview
		const previewToggles = getAllByTestId('agent-held-action-preview-toggle');
		await fireEvent.click(previewToggles[0]);
		await waitFor(() =>
			expect(getByTestId('agent-held-action-preview-body')).toHaveTextContent(
				'Deployment finished',
			),
		);

		// Click Run N actions
		const runBtn = getByTestId('agent-held-actions-run-btn');
		expect(runBtn).toHaveTextContent('Run 2 actions');
		await fireEvent.click(runBtn);
		expect(emitted('run-actions')).toEqual([[sampleActions]]);

		expect(trackOpenedHeldActionPreviewMock).toHaveBeenCalledExactlyOnceWith({
			agentId: 'agent-1',
		});
		expect(trackClickedRunHeldActionsMock).toHaveBeenCalledExactlyOnceWith({
			agentId: 'agent-1',
			actionCount: 2,
		});
	});

	it('runs one action from its card', async () => {
		const { getByTestId, getAllByTestId, emitted } = renderTray({
			props: { actions: sampleActions },
		});

		await fireEvent.click(getByTestId('agent-held-actions-toggle'));
		await waitFor(() => expect(getAllByTestId('agent-held-action-run-btn')).toHaveLength(2));
		const runOne = getAllByTestId('agent-held-action-run-btn')[1];
		expect(runOne).toHaveTextContent('Run 1 action');
		// Each card's button names its own action for screen readers.
		expect(
			getAllByTestId('agent-held-action-run-btn').map((button) =>
				button.getAttribute('aria-label'),
			),
		).toEqual(['Run 1 action: Post message in #ops', 'Run 1 action: Create issue ENG-123']);

		await fireEvent.click(runOne);
		expect(emitted('run-actions')).toEqual([[[sampleActions[1]]]]);
		expect(trackClickedRunHeldActionsMock).toHaveBeenCalledExactlyOnceWith({
			agentId: 'agent-1',
			actionCount: 1,
		});
	});

	it('keeps the other actions on hold after one ran', async () => {
		const { getByTestId, getAllByTestId, queryAllByTestId, emitted } = renderTray({
			props: {
				actions: [...sampleActions, { ...sampleActions[0], actionId: 'call-3' }],
				committed: {
					committedAt: new Date(2026, 10, 20, 14, 7, 0).toISOString(),
					results: [{ actionId: 'call-2', toolName: 'linear__create_issue', status: 'done' }],
				},
			},
		});

		const tray = getByTestId('agent-held-actions-tray');
		expect(tray).toHaveAttribute('data-state', 'on-hold');
		expect(getByTestId('agent-held-actions-count')).toHaveTextContent('2 actions on hold');
		// The note must not read as if every action ran.
		await waitFor(() =>
			expect(getByTestId('agent-held-actions-done-summary')).toHaveTextContent(
				'1 of 3 actions done. 2 actions still on hold.',
			),
		);
		const rows = getAllByTestId('agent-held-action-preview');
		expect(rows[1].querySelector('[data-icon="check"]')).toBeInTheDocument();
		// Screen readers hear which action ran, not only sighted users.
		expect(
			within(rows[1]).getByRole('button', { name: 'Create issue ENG-123 Done' }),
		).toBeInTheDocument();
		expect(within(rows[0]).queryByTestId('agent-held-action-done')).not.toBeInTheDocument();
		expect(queryAllByTestId('agent-held-action-run-btn')).toHaveLength(2);
		expect(rows[1].querySelector('[data-testid="agent-held-action-run-btn"]')).toBeNull();

		const runBtn = getByTestId('agent-held-actions-run-btn');
		expect(runBtn).toHaveTextContent('Run 2 actions');
		await fireEvent.click(runBtn);
		expect(emitted('run-actions')).toEqual([
			[[sampleActions[0], { ...sampleActions[0], actionId: 'call-3' }]],
		]);
		// The event counts only the actions that this click runs.
		expect(trackClickedRunHeldActionsMock).toHaveBeenCalledExactlyOnceWith({
			agentId: 'agent-1',
			actionCount: 2,
		});
	});

	it.each<[string, AgentTestRunCommitResult[], string, string]>([
		[
			'one ran and one is on hold',
			[{ actionId: 'call-1', toolName: 'slack__post_message', status: 'done' }],
			'agent-held-actions-done-summary',
			'1 of 2 actions done. 1 action still on hold.',
		],
		[
			'one failed and one is on hold',
			[{ actionId: 'call-1', toolName: 'slack__post_message', status: 'failed' }],
			'agent-held-actions-done-summary',
			'0 of 2 actions done and 1 failed. 1 action still on hold.',
		],
		[
			'no result came back for these actions',
			[],
			'agent-held-actions-note',
			'Nothing was sent or saved.',
		],
	])('describes the actions in the note when %s', async (_, results, noteTestId, note) => {
		const { getByTestId } = renderTray({
			props: {
				actions: sampleActions,
				committed: { committedAt: new Date(2026, 10, 20, 15, 30, 0).toISOString(), results },
			},
		});

		await waitFor(() => expect(getByTestId(noteTestId)).toHaveTextContent(note));
		expect(getByTestId(noteTestId)).not.toHaveTextContent('Done in your real apps');
	});

	it('shows no run button on the card when only one action is on hold', async () => {
		const { getByTestId, queryAllByTestId } = renderTray({
			props: {
				actions: sampleActions,
				committed: {
					committedAt: new Date(2026, 10, 20, 14, 7, 0).toISOString(),
					results: [{ actionId: 'call-1', toolName: 'slack__post_message', status: 'done' }],
				},
			},
		});

		await waitFor(() =>
			expect(getByTestId('agent-held-actions-run-btn')).toHaveTextContent('Run 1 action'),
		);
		expect(queryAllByTestId('agent-held-action-run-btn')).toHaveLength(0);
	});

	it('does not emit run-actions while the run is disabled', async () => {
		const { getByTestId, emitted, rerender } = renderTray({
			props: { actions: sampleActions, complete: false, runDisabled: true },
		});

		await fireEvent.click(getByTestId('agent-held-actions-toggle'));
		await waitFor(() => expect(getByTestId('agent-held-actions-run-btn')).toBeDisabled());
		await fireEvent.click(getByTestId('agent-held-actions-run-btn'));
		expect(emitted('run-actions')).toBeUndefined();
		expect(trackHeldActionsShownMock).not.toHaveBeenCalled();

		await rerender({ complete: true, runDisabled: false });
		expect(trackHeldActionsShownMock).toHaveBeenCalledExactlyOnceWith({
			agentId: 'agent-1',
			actionCount: 2,
		});
		expect(getByTestId('agent-held-actions-run-btn')).toBeEnabled();
		await fireEvent.click(getByTestId('agent-held-actions-run-btn'));
		expect(emitted('run-actions')).toEqual([[sampleActions]]);
	});

	it('does not track held actions of a reply that was complete when it mounted', async () => {
		// A reload or remount renders the reply from history: complete and not run.
		const { rerender } = renderTray({ props: { actions: sampleActions } });
		await rerender({ actions: [...sampleActions] });

		expect(trackHeldActionsShownMock).not.toHaveBeenCalled();
	});

	it('does not track a reply from history that waits for the test chat session', async () => {
		// Run stays disabled until the session id arrives, but the reply was already complete.
		const { getByTestId, rerender } = renderTray({
			props: { actions: sampleActions, complete: true, runDisabled: true },
		});
		await rerender({ complete: true, runDisabled: false });

		expect(getByTestId('agent-held-actions-count')).toHaveTextContent('2 actions on hold');
		expect(trackHeldActionsShownMock).not.toHaveBeenCalled();
	});

	it('tracks a streamed reply once when it completes, even before the session arrives', async () => {
		const { rerender } = renderTray({
			props: { actions: sampleActions, complete: false, runDisabled: true },
		});
		await rerender({ complete: true, runDisabled: true });
		await rerender({ complete: true, runDisabled: false });

		expect(trackHeldActionsShownMock).toHaveBeenCalledExactlyOnceWith({
			agentId: 'agent-1',
			actionCount: 2,
		});
	});

	it('updates in place to the done count and done summary after commit', () => {
		const committedAt = new Date(2026, 10, 20, 14, 7, 0).toISOString();
		const { getByTestId, queryByTestId } = renderTray({
			props: {
				actions: sampleActions,
				committed: {
					committedAt,
					results: [
						{ actionId: 'call-1', toolName: 'slack__post_message', status: 'done' },
						{ actionId: 'call-2', toolName: 'linear__create_issue', status: 'done' },
					],
				},
			},
		});

		expect(getByTestId('agent-held-actions-committed-banner')).toHaveTextContent('2 actions done');
		expect(
			getByTestId('agent-held-actions-toggle').querySelector('[data-icon="check"]'),
		).toBeInTheDocument();
		expect(getByTestId('agent-held-actions-done-summary')).toHaveTextContent(
			'Done in your real apps at 14:07.',
		);
		expect(queryByTestId('agent-held-actions-run-btn')).not.toBeInTheDocument();
	});
	it('says what each action did once it ran, and keeps a failed one as it was', async () => {
		const { getByTestId, getAllByTestId } = renderTray({
			props: {
				actions: sampleActions,
				committed: {
					committedAt: new Date(2026, 10, 20, 14, 7, 0).toISOString(),
					results: [
						{ actionId: 'call-1', toolName: 'slack__post_message', status: 'done' },
						{
							actionId: 'call-2',
							toolName: 'linear__create_issue',
							status: 'failed',
							error: 'Team not found',
						},
					],
				},
			},
		});

		await waitFor(() => expect(getAllByTestId('agent-held-action-preview')).toHaveLength(2));
		// Only the failed row opens, so its error shows without a click.
		await waitFor(() => expect(getAllByTestId('agent-held-action-preview-body')).toHaveLength(1));
		expect(getByTestId('agent-held-action-preview-body')).toHaveTextContent('Team not found');
		// The automatic open is not a user opening a preview.
		expect(trackOpenedHeldActionPreviewMock).not.toHaveBeenCalled();
		expect(getByTestId('agent-held-actions-done-summary')).toHaveTextContent(
			'Some actions failed. The rest ran in your real apps at 14:07.',
		);
		const rows = getAllByTestId('agent-held-action-preview-toggle');
		expect(rows[0]).toHaveTextContent('Post message in #ops');
		expect(rows[0].querySelector('[data-icon="check"]')).toBeInTheDocument();
		expect(rows[1]).toHaveTextContent('Create issue ENG-123');
		expect(rows[1].querySelector('[data-icon="check"]')).not.toBeInTheDocument();
		expect(getByTestId('agent-held-action-failed')).toHaveTextContent('Failed');
		expect(getByTestId('agent-held-actions-committed-banner')).toHaveTextContent(
			'1 of 2 actions done',
		);
		expect(
			getByTestId('agent-held-actions-toggle').querySelector('[data-icon="check"]'),
		).not.toBeInTheDocument();
	});

	it('does not show a replay as a success when every action failed', async () => {
		const { getByTestId, getAllByTestId } = renderTray({
			props: {
				actions: sampleActions,
				committed: {
					committedAt: new Date(2026, 10, 20, 14, 7, 0).toISOString(),
					results: [
						{ actionId: 'call-1', toolName: 'slack__post_message', status: 'failed' },
						{ actionId: 'call-2', toolName: 'linear__create_issue', status: 'failed' },
					],
				},
			},
		});

		await waitFor(() => expect(getAllByTestId('agent-held-action-failed')).toHaveLength(2));
		const banner = getByTestId('agent-held-actions-committed-banner');
		expect(banner).toHaveTextContent('2 actions failed');
		expect(banner).not.toHaveTextContent('done');
		expect(getByTestId('agent-held-actions-done-summary')).toHaveTextContent(
			'No actions finished. See why below, and check your apps before you try again.',
		);
		await waitFor(() => expect(getAllByTestId('agent-held-action-preview-body')).toHaveLength(2));
		expect(
			getByTestId('agent-held-actions-toggle').querySelector('[data-icon="check"]'),
		).not.toBeInTheDocument();
	});

	it('shows the verb of each action, so a delete reads apart from a create', async () => {
		const [deleteIssue] = extractHeldActions([
			{
				tool: 'linear__delete_issue',
				toolCallId: 'call-3',
				state: TOOL_CALL_STATE.DONE,
				simulation: { route: 'simulated', reason: 'served_from_world', evidence: ['world_write'] },
			},
		]);
		const { getAllByTestId } = renderTray({
			props: {
				actions: [sampleActions[1], deleteIssue],
				committed: {
					committedAt: new Date(2026, 10, 20, 14, 7, 0).toISOString(),
					results: [
						{ actionId: 'call-2', toolName: 'linear__create_issue', status: 'already_committed' },
						{ actionId: 'call-3', toolName: 'linear__delete_issue', status: 'done' },
					],
				},
			},
		});

		await waitFor(() => expect(getAllByTestId('agent-held-action-preview-toggle')).toHaveLength(2));
		const rows = getAllByTestId('agent-held-action-preview-toggle');
		expect(rows[0]).toHaveTextContent('Create issue ENG-123');
		// No target in the arguments, so the row keeps the app and the verb.
		expect(rows[1]).toHaveTextContent('Linear: Delete issue');
		for (const row of rows) {
			expect(row).not.toHaveTextContent(/saved|sent/);
			expect(row.querySelector('[data-icon="check"]')).toBeInTheDocument();
		}
	});

	it.each([
		['gmail', 'Gmail'],
		['github', 'GitHub'],
		['edit_message', 'Edit Message'],
	])('shows the name only once for the tool %s', async (tool, label) => {
		const actions = extractHeldActions([
			{
				tool,
				toolCallId: 'call-1',
				state: TOOL_CALL_STATE.DONE,
				simulation: { route: 'simulated', reason: 'served_from_world', evidence: ['world_write'] },
			},
		]);
		const { getByTestId } = renderTray({ props: { actions } });

		await fireEvent.click(getByTestId('agent-held-actions-toggle'));
		await waitFor(() =>
			expect(getByTestId('agent-held-action-preview-toggle')).toHaveTextContent(label),
		);
		expect(getByTestId('agent-held-action-preview-toggle')).not.toHaveTextContent(':');
	});
});

describe('AgentRunHeldActionsModal', () => {
	const renderModal = createComponentRenderer(AgentRunHeldActionsModal, {
		pinia: createTestingPinia(),
		global: { stubs: { AgentModal: AgentModalTestStub } },
	});

	it('lists each action with its target and emits confirm', async () => {
		const { emitted } = renderModal({
			props: { open: true, actions: sampleActions },
		});

		expect(
			screen.getByRole('heading', { name: 'Run these actions for real?' }),
		).toBeInTheDocument();
		const items = screen.getAllByTestId('agent-run-held-actions-item');
		expect(items).toHaveLength(2);
		expect(screen.getByTestId('agent-run-held-actions-description')).toHaveTextContent(
			"These actions from this test will run in your real apps. This can't be undone.",
		);
		expect(items[0]).toHaveTextContent('Post message in #ops');
		expect(items[1]).toHaveTextContent('Create issue ENG-123');

		await fireEvent.click(screen.getByTestId('agent-run-held-actions-confirm'));
		expect(emitted('confirm')).toHaveLength(1);
	});

	it('uses the singular for one action', () => {
		renderModal({ props: { open: true, actions: [sampleActions[1]] } });

		expect(screen.getByRole('heading', { name: 'Run this action for real?' })).toBeInTheDocument();
		expect(screen.getByTestId('agent-run-held-actions-description')).toHaveTextContent(
			"This action from this test will run in your real app. This can't be undone.",
		);
		expect(screen.getByTestId('agent-run-held-actions-confirm')).toHaveTextContent('Run 1 action');
	});

	it('shows the target under the title only when the title does not name it', () => {
		const [named] = extractHeldActions([heldCall('linear__update_issue', { issueId: 'BILL-482' })]);
		const [unnamed] = extractHeldActions([
			heldCall('linear__update_issue', { issueId: '2f1c6c9e-uuid', title: 'Hi' }, 'call-2'),
		]);
		renderModal({ props: { open: true, actions: [named, unnamed] } });

		const items = screen.getAllByTestId('agent-run-held-actions-item');
		expect(items[0]).toHaveTextContent(/^Update issue BILL-482$/);
		expect(items[1]).toHaveTextContent('Linear: Update issue');
		expect(items[1]).toHaveTextContent('2f1c6c9e-uuid');
	});
});

describe('useAgentHeldActions', () => {
	beforeEach(() => {
		commitAgentTestRunActionsMock.mockReset();
	});

	it('commits held actions and stores the response per reply', async () => {
		const committedAt = new Date(2026, 10, 20, 15, 30, 0).toISOString();
		const response = {
			committedAt,
			results: [
				{ actionId: 'call-1', toolName: 'slack__post_message', status: 'done' },
				{ actionId: 'call-2', toolName: 'linear__create_issue', status: 'done' },
			],
		};
		commitAgentTestRunActionsMock.mockResolvedValueOnce(response);

		const state = useAgentHeldActions({
			projectId: ref('p1'),
			agentId: ref('a1'),
			sessionId: ref('chat-1'),
		});

		state.openConfirmModal('reply-1', sampleActions);
		expect(state.confirmModalOpen.value).toBe(true);

		expect(await state.confirmCommit()).toBe(true);
		expect(commitAgentTestRunActionsMock).toHaveBeenCalledWith(
			{ baseUrl: 'http://localhost:5678' },
			'p1',
			'a1',
			{
				testChatId: 'chat-1',
				actionIds: ['call-1', 'call-2'],
			},
		);
		expect(state.confirmModalOpen.value).toBe(false);
		expect(state.committedByReply.value['reply-1']).toEqual(response);
	});

	it('runs one action of a reply, then the rest, and keeps both results', async () => {
		commitAgentTestRunActionsMock
			.mockResolvedValueOnce({
				committedAt: new Date(2026, 10, 20, 15, 30, 0).toISOString(),
				results: [{ actionId: 'call-2', toolName: 'linear__create_issue', status: 'done' }],
			})
			.mockResolvedValueOnce({
				committedAt: new Date(2026, 10, 20, 15, 31, 0).toISOString(),
				results: [{ actionId: 'call-1', toolName: 'slack__post_message', status: 'done' }],
			});

		const state = useAgentHeldActions({
			projectId: ref('p1'),
			agentId: ref('a1'),
			sessionId: ref('chat-1'),
		});

		state.openConfirmModal('reply-1', [sampleActions[1]]);
		expect(await state.confirmCommit()).toBe(true);
		expect(commitAgentTestRunActionsMock).toHaveBeenLastCalledWith(expect.anything(), 'p1', 'a1', {
			testChatId: 'chat-1',
			actionIds: ['call-2'],
		});
		expect(state.committedByReply.value['reply-1'].results.map((r) => r.actionId)).toEqual([
			'call-2',
		]);

		state.openConfirmModal('reply-1', [sampleActions[0]]);
		expect(await state.confirmCommit()).toBe(true);
		expect(state.committedByReply.value['reply-1'].results.map((r) => r.actionId)).toEqual([
			'call-2',
			'call-1',
		]);
		expect(state.sentCount.value).toBe(2);
	});

	it('keeps the first result of an action that a later run reports as already committed', () => {
		const merged = mergeCommitResponses(
			{
				committedAt: 'first',
				results: [{ actionId: 'call-1', toolName: 'slack__post_message', status: 'done' }],
			},
			{
				committedAt: 'second',
				results: [
					{ actionId: 'call-1', toolName: 'slack__post_message', status: 'already_committed' },
					{ actionId: 'call-2', toolName: 'linear__create_issue', status: 'failed' },
				],
			},
		);

		expect(merged).toEqual({
			committedAt: 'second',
			results: [
				{ actionId: 'call-1', toolName: 'slack__post_message', status: 'done' },
				{ actionId: 'call-2', toolName: 'linear__create_issue', status: 'failed' },
			],
		});
	});

	it('keeps the busy state of a new commit when a commit for an earlier chat settles', async () => {
		const settle: Array<{ resolve: (value: unknown) => void; reject: (error: Error) => void }> = [];
		commitAgentTestRunActionsMock.mockImplementation(
			async () =>
				await new Promise((resolve, reject) => {
					settle.push({ resolve, reject });
				}),
		);

		const sessionId = ref('chat-1');
		const state = useAgentHeldActions({
			projectId: ref('p1'),
			agentId: ref('a1'),
			sessionId,
		});

		state.openConfirmModal('reply-1', sampleActions);
		const firstCommit = state.confirmCommit();
		expect(state.committingReplyId.value).toBe('reply-1');

		sessionId.value = 'chat-2';
		await nextTick();
		expect(state.committingReplyId.value).toBeNull();

		state.openConfirmModal('reply-2', sampleActions);
		const secondCommit = state.confirmCommit();
		expect(state.committingReplyId.value).toBe('reply-2');

		// The commit for the earlier chat fails after the new commit starts.
		settle[0].reject(new Error('Old chat failed'));
		expect(await firstCommit).toBe(false);
		expect(state.committingReplyId.value).toBe('reply-2');
		expect(state.commitError.value).toBeNull();
		expect(state.confirmModalOpen.value).toBe(true);

		const response = { committedAt: new Date().toISOString(), results: [] };
		settle[1].resolve(response);
		expect(await secondCommit).toBe(true);
		expect(state.committingReplyId.value).toBeNull();
		expect(state.committedByReply.value).toEqual({ 'reply-2': response });
	});

	it('shows an error and keeps the modal open when there is no test chat session', async () => {
		const state = useAgentHeldActions({
			projectId: ref('p1'),
			agentId: ref('a1'),
			sessionId: ref(undefined),
		});

		state.openConfirmModal('reply-1', sampleActions);
		expect(await state.confirmCommit()).toBe(false);

		expect(commitAgentTestRunActionsMock).not.toHaveBeenCalled();
		expect(state.confirmModalOpen.value).toBe(true);
		expect(state.commitError.value).toBe(
			'This test chat is no longer available. Start a new test to run these actions.',
		);
	});

	it('shows localized text instead of the server message, and clears it on a retry', async () => {
		commitAgentTestRunActionsMock.mockRejectedValueOnce(
			new ResponseError('Request failed with status code 500', { httpStatusCode: 500 }),
		);
		const response = { committedAt: new Date().toISOString(), results: [] };
		commitAgentTestRunActionsMock.mockResolvedValueOnce(response);

		const state = useAgentHeldActions({
			projectId: ref('p1'),
			agentId: ref('a1'),
			sessionId: ref('chat-1'),
		});

		state.openConfirmModal('reply-1', sampleActions);
		expect(await state.confirmCommit()).toBe(false);
		expect(state.commitError.value).toBe('Could not run these actions. Try again.');
		expect(state.confirmModalOpen.value).toBe(true);
		expect(state.committingReplyId.value).toBeNull();

		expect(await state.confirmCommit()).toBe(true);
		expect(commitAgentTestRunActionsMock).toHaveBeenCalledTimes(2);
		expect(state.commitError.value).toBeNull();
		expect(state.confirmModalOpen.value).toBe(false);
		expect(state.committedByReply.value).toEqual({ 'reply-1': response });
	});

	it('says the test chat is gone when the server cannot find the session', async () => {
		commitAgentTestRunActionsMock.mockRejectedValueOnce(
			new ResponseError('Test chat session not found.', { httpStatusCode: 404 }),
		);

		const state = useAgentHeldActions({
			projectId: ref('p1'),
			agentId: ref('a1'),
			sessionId: ref('chat-1'),
		});

		state.openConfirmModal('reply-1', sampleActions);
		expect(await state.confirmCommit()).toBe(false);
		expect(state.commitError.value).toBe(
			'This test chat is no longer available. Start a new test to run these actions.',
		);
	});

	it('ignores a second confirm and a cancel while a commit is in progress', async () => {
		let resolveCommit: (value: unknown) => void = () => {};
		commitAgentTestRunActionsMock.mockImplementationOnce(
			async () =>
				await new Promise((resolve) => {
					resolveCommit = resolve;
				}),
		);

		const state = useAgentHeldActions({
			projectId: ref('p1'),
			agentId: ref('a1'),
			sessionId: ref('chat-1'),
		});

		state.openConfirmModal('reply-1', sampleActions);
		const firstCommit = state.confirmCommit();

		expect(await state.confirmCommit()).toBe(false);
		state.cancelConfirmModal();
		state.confirmModalOpen.value = false;
		expect(state.confirmModalOpen.value).toBe(true);
		expect(commitAgentTestRunActionsMock).toHaveBeenCalledTimes(1);

		resolveCommit({ committedAt: new Date().toISOString(), results: [] });
		expect(await firstCommit).toBe(true);
		expect(state.confirmModalOpen.value).toBe(false);
	});

	it('counts the actions of the chat that ran, across replies, without failed ones', async () => {
		const state = useAgentHeldActions({
			projectId: ref('p1'),
			agentId: ref('a1'),
			sessionId: ref('chat-1'),
		});
		expect(state.sentCount.value).toBe(0);

		commitAgentTestRunActionsMock.mockResolvedValueOnce({
			committedAt: new Date().toISOString(),
			results: [
				{ actionId: 'call-1', toolName: 'slack__post_message', status: 'done' },
				{ actionId: 'call-2', toolName: 'linear__create_issue', status: 'failed' },
			],
		});
		state.openConfirmModal('reply-1', sampleActions);
		await state.confirmCommit();
		expect(state.sentCount.value).toBe(1);

		commitAgentTestRunActionsMock.mockResolvedValueOnce({
			committedAt: new Date().toISOString(),
			results: [{ actionId: 'call-3', toolName: 'gmail_send_email', status: 'already_committed' }],
		});
		state.openConfirmModal('reply-2', [{ ...sampleActions[0], actionId: 'call-3' }]);
		await state.confirmCommit();
		expect(state.sentCount.value).toBe(2);
	});
});

describe('focus after a run of held actions', () => {
	const thirdAction: AgentHeldAction = { ...sampleActions[0], actionId: 'call-3' };

	/** The tray and the confirm dialog, wired as in the agent builder. */
	const Harness = defineComponent({
		components: { AgentHeldActionsTray, AgentRunHeldActionsModal },
		props: { actions: { type: Array as PropType<AgentHeldAction[]>, required: true } },
		setup() {
			const state = useAgentHeldActions({
				projectId: ref('p1'),
				agentId: ref('a1'),
				sessionId: ref('chat-1'),
			});
			return { state };
		},
		template: `
			<div>
				<AgentHeldActionsTray
					reply-id="reply-1"
					:actions="actions"
					:committed="state.committedByReply.value['reply-1']"
					:busy="state.committingReplyId.value === 'reply-1'"
					@run-actions="state.openConfirmModal('reply-1', $event)"
				/>
				<AgentRunHeldActionsModal
					v-model:open="state.confirmModalOpen.value"
					:actions="state.pendingActions.value"
					:busy="state.committingReplyId.value !== null"
					@confirm="state.confirmCommit"
					@cancel="state.cancelConfirmModal"
					@close-auto-focus="state.onConfirmModalCloseAutoFocus"
				/>
			</div>
		`,
	});

	const renderHarness = createComponentRenderer(Harness, {
		pinia: createTestingPinia(),
		global: { stubs: { AgentModal: AgentModalTestStub } },
	});

	function commitsAs(actionIds: string[]) {
		commitAgentTestRunActionsMock.mockResolvedValueOnce({
			committedAt: new Date(2026, 10, 20, 15, 30, 0).toISOString(),
			results: actionIds.map((actionId) => ({ actionId, toolName: 'tool', status: 'done' })),
		});
	}

	async function runAndConfirm(button: HTMLElement) {
		button.focus();
		await fireEvent.click(button);
		await fireEvent.click(await screen.findByTestId('agent-run-held-actions-confirm'));
		await waitFor(() =>
			expect(screen.queryByTestId('agent-run-held-actions-confirm')).not.toBeInTheDocument(),
		);
	}

	beforeEach(() => {
		commitAgentTestRunActionsMock.mockReset();
	});

	it("moves focus to the next card's run button", async () => {
		commitsAs(['call-1']);
		const { getByTestId, getAllByTestId } = renderHarness({
			props: { actions: [...sampleActions, thirdAction] },
		});
		await fireEvent.click(getByTestId('agent-held-actions-toggle'));
		await waitFor(() => expect(getAllByTestId('agent-held-action-run-btn')).toHaveLength(3));

		await runAndConfirm(getAllByTestId('agent-held-action-run-btn')[0]);

		await waitFor(() =>
			expect(document.activeElement).toHaveAttribute(
				'aria-label',
				'Run 1 action: Create issue ENG-123',
			),
		);
	});

	it('moves focus to the run-all button when no card button is left', async () => {
		commitsAs(['call-1']);
		const { getByTestId, getAllByTestId } = renderHarness({ props: { actions: sampleActions } });
		await fireEvent.click(getByTestId('agent-held-actions-toggle'));
		await waitFor(() => expect(getAllByTestId('agent-held-action-run-btn')).toHaveLength(2));

		await runAndConfirm(getAllByTestId('agent-held-action-run-btn')[0]);

		await waitFor(() =>
			expect(document.activeElement).toBe(getByTestId('agent-held-actions-run-btn')),
		);
		expect(getByTestId('agent-held-actions-run-btn')).toHaveTextContent('Run 1 action');
	});

	it('moves focus to the tray toggle when every action ran', async () => {
		commitsAs(['call-1', 'call-2']);
		const { getByTestId } = renderHarness({ props: { actions: sampleActions } });
		await fireEvent.click(getByTestId('agent-held-actions-toggle'));

		await runAndConfirm(await waitFor(() => getByTestId('agent-held-actions-run-btn')));

		await waitFor(() =>
			expect(document.activeElement).toBe(getByTestId('agent-held-actions-toggle')),
		);
	});

	it('leaves focus alone when the dialog is cancelled', async () => {
		const { getByTestId, getAllByTestId } = renderHarness({ props: { actions: sampleActions } });
		await fireEvent.click(getByTestId('agent-held-actions-toggle'));
		await waitFor(() => expect(getAllByTestId('agent-held-action-run-btn')).toHaveLength(2));
		const runOne = getAllByTestId('agent-held-action-run-btn')[0];
		runOne.focus();

		await fireEvent.click(runOne);
		await fireEvent.click(await screen.findByTestId('agent-modal-cancel'));
		await waitFor(() =>
			expect(screen.queryByTestId('agent-run-held-actions-confirm')).not.toBeInTheDocument(),
		);
		await nextTick();

		expect(commitAgentTestRunActionsMock).not.toHaveBeenCalled();
		expect(document.activeElement).toBe(runOne);
	});
});

describe('AgentTestChatSentStatus', () => {
	const renderSentStatus = createComponentRenderer(AgentTestChatSentStatus, {
		pinia: createTestingPinia(),
	});

	it('shows nothing before a run, but keeps the live region mounted', () => {
		const { getByRole, queryByTestId } = renderSentStatus({ props: { sentCount: 0 } });
		expect(queryByTestId('agent-test-chat-sent-status')).not.toBeInTheDocument();
		expect(getByRole('status')).toBeEmptyDOMElement();
	});

	it('says how many actions were sent after a run', () => {
		const { getByTestId, getByRole } = renderSentStatus({ props: { sentCount: 4 } });
		const status = getByTestId('agent-test-chat-sent-status');
		expect(within(status).getByText('4 sent')).toHaveAttribute('aria-hidden', 'true');
		expect(getByRole('status')).toHaveTextContent('4 actions sent to your apps');
		// Screen readers must reach the full text: nothing above it is aria-hidden.
		const fullText = within(status).getByText('4 actions sent to your apps');
		expect(fullText.closest('[aria-hidden="true"]')).toBeNull();
	});

	it('uses the singular for one action', () => {
		const { getByRole } = renderSentStatus({ props: { sentCount: 1 } });
		expect(getByRole('status')).toHaveTextContent('1 action sent to your apps');
	});

	it('fills the live region when the first action is sent', async () => {
		const { getByRole, rerender } = renderSentStatus({ props: { sentCount: 0 } });
		const region = getByRole('status');

		await rerender({ sentCount: 2 });

		expect(getByRole('status')).toBe(region);
		expect(region).toHaveTextContent('2 actions sent to your apps');
	});
});
