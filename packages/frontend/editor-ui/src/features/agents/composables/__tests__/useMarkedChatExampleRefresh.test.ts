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
const loaded = ref(true);
const states = ref<Record<string, string>>({});

vi.mock('@/features/agents/composables/useAgentsModelComparisonFlag', () => ({
	useAgentsModelComparisonFlag: () => flag,
}));
vi.mock('@/features/agents/composables/useAgentPermissions', () => ({
	useAgentPermissions: () => ({ canUpdate }),
}));
vi.mock('@/features/agents/agentGoldCases.store', () => ({
	useAgentGoldCasesStore: () => ({
		refreshMessages,
		isLoadedFor: () => loaded.value,
		stateFor: (threadId: string) => states.value[threadId] ?? 'empty',
	}),
}));

const messagingState = ref<MessagingState>('idle');
const testRun = ref(true);
const sessionId = ref('t1');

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
					sessionId: sessionId.value,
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
		sessionId.value = 't1';
		loaded.value = true;
		states.value = {};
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

	describe('when a marked chat opens', () => {
		it('refreshes an idle marked chat once', async () => {
			states.value = { t1: 'gold' };
			mountHost();
			await nextTick();
			host?.vm.$forceUpdate();
			await nextTick();

			expect(refreshMessages).toHaveBeenCalledTimes(1);
			expect(refreshMessages).toHaveBeenCalledWith('p1', 'a1', 't1');
		});

		it('does not refresh an unmarked or a rejected chat', async () => {
			states.value = { t2: 'rejected' };
			mountHost();
			await nextTick();
			sessionId.value = 't2';
			await nextTick();

			expect(refreshMessages).not.toHaveBeenCalled();
		});

		it('refreshes when the examples load after the chat opened', async () => {
			loaded.value = false;
			mountHost();
			await nextTick();
			expect(refreshMessages).not.toHaveBeenCalled();

			states.value = { t1: 'gold' };
			loaded.value = true;
			await nextTick();
			loaded.value = false;
			await nextTick();
			loaded.value = true;
			await nextTick();

			expect(refreshMessages).toHaveBeenCalledTimes(1);
		});

		it('does not refresh on open while a reply streams, only when the turn ends', async () => {
			states.value = { t1: 'gold' };
			messagingState.value = 'receiving';
			mountHost();
			await nextTick();
			expect(refreshMessages).not.toHaveBeenCalled();

			messagingState.value = 'idle';
			await nextTick();

			expect(refreshMessages).toHaveBeenCalledTimes(1);
		});

		it('keeps the refresh on open of a reply that ends before the examples load', async () => {
			states.value = { t1: 'gold' };
			loaded.value = false;
			messagingState.value = 'receiving';
			mountHost();
			await nextTick();

			// The end of the turn calls the store, which skips the request while the examples are unknown.
			messagingState.value = 'idle';
			await nextTick();
			const callsAtTurnEnd = refreshMessages.mock.calls.length;

			loaded.value = true;
			await nextTick();

			expect(refreshMessages).toHaveBeenCalledTimes(callsAtTurnEnd + 1);
			expect(refreshMessages).toHaveBeenLastCalledWith('p1', 'a1', 't1');
		});

		it('refreshes the new session when the user opens another marked chat', async () => {
			states.value = { t1: 'gold', t2: 'gold', t3: 'rejected' };
			mountHost();
			await nextTick();
			sessionId.value = 't3';
			await nextTick();
			sessionId.value = 't2';
			await nextTick();

			expect(refreshMessages).toHaveBeenCalledTimes(2);
			expect(refreshMessages).toHaveBeenNthCalledWith(1, 'p1', 'a1', 't1');
			expect(refreshMessages).toHaveBeenNthCalledWith(2, 'p1', 'a1', 't2');
		});

		it('does nothing outside a test chat, without the flag or without canUpdate', async () => {
			states.value = { t1: 'gold' };
			testRun.value = false;
			mountHost();
			await nextTick();
			host?.unmount();
			testRun.value = true;
			flag.value = false;
			mountHost();
			await nextTick();
			host?.unmount();
			flag.value = true;
			canUpdate.value = false;
			mountHost();
			await nextTick();

			expect(refreshMessages).not.toHaveBeenCalled();
		});
	});
});
