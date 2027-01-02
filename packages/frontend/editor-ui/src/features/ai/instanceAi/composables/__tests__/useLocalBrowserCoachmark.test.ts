import { mount } from '@vue/test-utils';
import { computed, defineComponent, nextTick, ref } from 'vue';

import type { ToolConnectionStatus } from '@/features/shared/toolsConnection/types';
import { CloudBrowserTasksKey, type CloudBrowserTask } from '../useCloudBrowserTasks';
import {
	LOCAL_BROWSER_COACHMARK_STORAGE_KEY,
	useLocalBrowserCoachmark,
} from '../useLocalBrowserCoachmark';

const { settings } = vi.hoisted(() => ({
	settings: {
		isBrowserUseAvailable: true,
		browserStatusLoaded: true,
		browserUseConnectionStatus: 'none' as ToolConnectionStatus,
	},
}));

vi.mock('../../instanceAiSettings.store', () => ({
	useInstanceAiSettingsStore: () => settings,
}));

function makeTask(overrides: Partial<CloudBrowserTask> = {}): CloudBrowserTask {
	return {
		agentId: 'agent-1',
		taskId: 'task-1',
		title: 'Find the price',
		state: 'running',
		sessionKey: 'tc-1',
		...overrides,
	};
}

/** Runs the composable in a component, the way the + menu does. `null` provides no task list. */
function setup(initial: CloudBrowserTask[] | null) {
	const tasks = ref(initial ?? []);
	let coachmark!: ReturnType<typeof useLocalBrowserCoachmark>;
	mount(
		defineComponent({
			setup() {
				coachmark = useLocalBrowserCoachmark();
				return () => null;
			},
		}),
		{
			global: {
				provide: initial ? { [CloudBrowserTasksKey]: computed(() => tasks.value) } : {},
			},
		},
	);
	return { tasks, coachmark };
}

describe('useLocalBrowserCoachmark', () => {
	beforeEach(() => {
		settings.isBrowserUseAvailable = true;
		settings.browserStatusLoaded = true;
		settings.browserUseConnectionStatus = 'none';
		localStorage.removeItem(LOCAL_BROWSER_COACHMARK_STORAGE_KEY);
	});

	it('does not show again after the user dismisses it', async () => {
		const { coachmark } = setup([makeTask()]);

		coachmark.onDismissCoachmark();
		await nextTick();

		expect(coachmark.shouldShowCoachmark.value).toBe(false);
		expect(setup([makeTask()]).coachmark.shouldShowCoachmark.value).toBe(false);
	});

	it('shows while a task runs in an open browser', () => {
		const { coachmark } = setup([makeTask()]);

		expect(coachmark.shouldShowCoachmark.value).toBe(true);
	});

	it('waits until the first site passes its access check', () => {
		const { tasks, coachmark } = setup([makeTask({ sessionKey: '' })]);

		expect(coachmark.shouldShowCoachmark.value).toBe(false);

		tasks.value = [makeTask({ sessionKey: 'tc-1' })];

		expect(coachmark.shouldShowCoachmark.value).toBe(true);
	});

	it.each(['done', 'failed'] as const)('does not show for a task that is %s', (state) => {
		const { coachmark } = setup([makeTask({ state })]);

		expect(coachmark.shouldShowCoachmark.value).toBe(false);
	});

	it('does not show outside a thread, where no task list is provided', () => {
		const { coachmark } = setup(null);

		expect(coachmark.shouldShowCoachmark.value).toBe(false);
	});

	it('does not show when the user cannot connect a local browser', () => {
		settings.isBrowserUseAvailable = false;
		const { coachmark } = setup([makeTask()]);

		expect(coachmark.shouldShowCoachmark.value).toBe(false);
	});

	it('does not show before the local browser status has loaded', () => {
		settings.browserStatusLoaded = false;
		const { coachmark } = setup([makeTask()]);

		expect(coachmark.shouldShowCoachmark.value).toBe(false);
	});

	it.each(['connected', 'connecting', 'disconnected'] as const)(
		'does not show when the local browser is %s',
		(status) => {
			settings.browserUseConnectionStatus = status;
			const { coachmark } = setup([makeTask()]);

			expect(coachmark.shouldShowCoachmark.value).toBe(false);
		},
	);
});
