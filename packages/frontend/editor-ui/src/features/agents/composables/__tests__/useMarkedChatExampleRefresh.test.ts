import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, nextTick, ref } from 'vue';

import { useMarkedChatExampleRefresh } from '@/features/agents/composables/useMarkedChatExampleRefresh';

type MessagingState =
	| 'idle'
	| 'waitingFirstChunk'
	| 'receiving'
	| 'checkingInput'
	| 'checkingOutput';

const flag = ref(true);
const canUpdate = ref(true);
const refreshMessages = vi.fn();

vi.mock('@/features/agents/composables/useAgentsModelComparisonFlag', () => ({
	useAgentsModelComparisonFlag: () => flag,
}));
vi.mock('@/features/agents/composables/useAgentPermissions', () => ({
	useAgentPermissions: () => ({ canUpdate }),
}));
vi.mock('@/features/agents/agentGoldCases.store', () => ({
	useAgentGoldCasesStore: () => ({ refreshMessages }),
}));

const messagingState = ref<MessagingState>('idle');
const testRun = ref(true);

let host: ReturnType<typeof mount> | undefined;

function mountHost() {
	host = mount(
		defineComponent({
			setup() {
				useMarkedChatExampleRefresh(() => ({
					messagingState: messagingState.value,
					testRun: testRun.value,
					projectId: 'p1',
					agentId: 'a1',
					sessionId: 't1',
				}));
				return () => null;
			},
		}),
	);
}

async function runTurn() {
	messagingState.value = 'receiving';
	await nextTick();
	messagingState.value = 'idle';
	await nextTick();
}

describe('useMarkedChatExampleRefresh', () => {
	beforeEach(() => {
		flag.value = true;
		canUpdate.value = true;
		testRun.value = true;
		messagingState.value = 'idle';
		refreshMessages.mockReset().mockResolvedValue(undefined);
	});

	afterEach(() => {
		host?.unmount();
		host = undefined;
	});

	it('refreshes the saved messages when a turn of the test chat ends', async () => {
		mountHost();

		await runTurn();

		expect(refreshMessages).toHaveBeenCalledTimes(1);
		expect(refreshMessages).toHaveBeenCalledWith('p1', 'a1', 't1');
	});

	it('does nothing before a turn ends', async () => {
		mountHost();
		messagingState.value = 'waitingFirstChunk';
		await nextTick();
		messagingState.value = 'receiving';
		await nextTick();

		expect(refreshMessages).not.toHaveBeenCalled();
	});

	it('does nothing outside a test chat', async () => {
		testRun.value = false;
		mountHost();

		await runTurn();

		expect(refreshMessages).not.toHaveBeenCalled();
	});

	it('does nothing without the flag or without canUpdate', async () => {
		flag.value = false;
		mountHost();
		await runTurn();
		flag.value = true;
		canUpdate.value = false;
		await runTurn();

		expect(refreshMessages).not.toHaveBeenCalled();
	});

	it('ignores a failed refresh, so the chat continues', async () => {
		const unhandled = vi.fn();
		process.on('unhandledRejection', unhandled);
		refreshMessages.mockRejectedValue(new Error('A failed session cannot be a gold case.'));
		mountHost();

		await runTurn();
		await new Promise((resolve) => setTimeout(resolve, 0));

		process.off('unhandledRejection', unhandled);
		expect(refreshMessages).toHaveBeenCalledTimes(1);
		expect(unhandled).not.toHaveBeenCalled();
	});
});
