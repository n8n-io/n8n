import { defineComponent, h, ref } from 'vue';
import { mount } from '@vue/test-utils';
import type { ExecutionSummary } from 'n8n-workflow';
import type { ExecutionNavigation } from '@/app/constants/injectionKeys';
import {
	injectExecutionNavigation,
	provideExecutionNavigation,
	type ProvideExecutionNavigationOptions,
} from './useExecutionNavigation';

const createExecutions = (...ids: string[]) => ids.map((id) => ({ id }) as ExecutionSummary);

function setup(overrides: Partial<ProvideExecutionNavigationOptions> = {}) {
	const executions = ref(createExecutions('3', '2', '1'));
	const currentExecutionId = ref<string | undefined>('2');
	const hasMore = ref(false);
	const loadMore = vi.fn(async () => {});
	const openExecution = vi.fn(async () => {});
	let injected: ExecutionNavigation | undefined;

	const Child = defineComponent({
		setup() {
			injected = injectExecutionNavigation();
			return () => h('div');
		},
	});
	const Parent = defineComponent({
		setup() {
			provideExecutionNavigation({
				executions,
				currentExecutionId,
				hasMore,
				loadMore,
				openExecution,
				...overrides,
			});
			return () => h(Child);
		},
	});
	mount(Parent);

	if (!injected) {
		throw new Error('Execution navigation was not provided');
	}

	return { navigation: injected, executions, currentExecutionId, hasMore, loadMore, openExecution };
}

describe('useExecutionNavigation', () => {
	it('returns undefined outside a provider', () => {
		let injected: ExecutionNavigation | undefined = {} as ExecutionNavigation;
		mount(
			defineComponent({
				setup() {
					injected = injectExecutionNavigation();
					return () => h('div');
				},
			}),
		);

		expect(injected).toBeUndefined();
	});

	it('opens the newer and older neighbours with the node id', async () => {
		const { navigation, openExecution } = setup();

		expect(navigation.getAdjacentExecution('newer')?.id).toBe('3');
		expect(navigation.getAdjacentExecution('older')?.id).toBe('1');

		await navigation.navigate('newer', { nodeId: 'node-1' });
		expect(openExecution).toHaveBeenLastCalledWith('3', 'node-1');

		await navigation.navigate('older', { nodeId: 'node-1' });
		expect(openExecution).toHaveBeenLastCalledWith('1', 'node-1');
	});

	it('does not navigate past the newest execution', async () => {
		const { navigation, currentExecutionId, openExecution } = setup();
		currentExecutionId.value = '3';

		expect(navigation.getAdjacentExecution('newer')).toBeUndefined();

		await navigation.navigate('newer');
		expect(openExecution).not.toHaveBeenCalled();
	});

	it('does not navigate when the current execution is not in the filtered list', async () => {
		const { navigation, currentExecutionId, hasMore, openExecution } = setup();
		currentExecutionId.value = 'filtered-out';
		hasMore.value = true;

		expect(navigation.getAdjacentExecution('newer')).toBeUndefined();
		expect(navigation.getAdjacentExecution('older')).toBeUndefined();
		expect(navigation.canLoadOlder()).toBe(false);

		await navigation.navigate('older');
		expect(openExecution).not.toHaveBeenCalled();
	});

	it('loads the next page to open an older execution after the last loaded one', async () => {
		const { navigation, executions, currentExecutionId, hasMore, loadMore, openExecution } =
			setup();
		currentExecutionId.value = '1';

		expect(navigation.getAdjacentExecution('older')).toBeUndefined();
		expect(navigation.canLoadOlder()).toBe(false);

		hasMore.value = true;
		expect(navigation.canLoadOlder()).toBe(true);

		loadMore.mockImplementation(async () => {
			executions.value = [...executions.value, ...createExecutions('0')];
		});

		await navigation.navigate('older', { nodeId: 'node-1' });

		expect(loadMore).toHaveBeenCalledTimes(1);
		expect(openExecution).toHaveBeenCalledWith('0', 'node-1');
	});

	it('stays on the execution when the next page has no executions', async () => {
		const { navigation, currentExecutionId, hasMore, loadMore, openExecution } = setup();
		currentExecutionId.value = '1';
		hasMore.value = true;

		await navigation.navigate('older');

		expect(loadMore).toHaveBeenCalledTimes(1);
		expect(openExecution).not.toHaveBeenCalled();
	});

	it('does not open an execution if the NDV closed while the page loaded', async () => {
		const { navigation, executions, currentExecutionId, hasMore, loadMore, openExecution } =
			setup();
		currentExecutionId.value = '1';
		hasMore.value = true;
		let isNdvOpen = true;
		loadMore.mockImplementation(async () => {
			executions.value = [...executions.value, ...createExecutions('0')];
			isNdvOpen = false;
		});

		await navigation.navigate('older', { nodeId: 'node-1', isCancelled: () => !isNdvOpen });

		expect(openExecution).not.toHaveBeenCalled();
	});

	it('does not open an execution if the user opened another one while the page loaded', async () => {
		const { navigation, executions, currentExecutionId, hasMore, loadMore, openExecution } =
			setup();
		currentExecutionId.value = '1';
		hasMore.value = true;
		loadMore.mockImplementation(async () => {
			executions.value = [...executions.value, ...createExecutions('0')];
			currentExecutionId.value = '3';
		});

		await navigation.navigate('older');

		expect(openExecution).not.toHaveBeenCalled();
	});
});
