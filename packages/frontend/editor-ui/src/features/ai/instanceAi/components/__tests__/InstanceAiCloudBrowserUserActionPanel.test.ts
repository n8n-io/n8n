import { fireEvent } from '@testing-library/vue';

import { createComponentRenderer } from '@/__tests__/render';

import { computed, reactive } from 'vue';

import {
	CloudBrowserLiveViewsKey,
	type CloudBrowserLiveView,
} from '../../composables/useCloudBrowserLiveViews';
import {
	CloudBrowserTasksKey,
	type CloudBrowserTask,
} from '../../composables/useCloudBrowserTasks';
import InstanceAiCloudBrowserUserActionPanel from '../InstanceAiCloudBrowserUserActionPanel.vue';

const renderComponent = createComponentRenderer(InstanceAiCloudBrowserUserActionPanel);

function makeTask(overrides: Partial<CloudBrowserTask> = {}): CloudBrowserTask {
	return {
		agentId: 'agent-1',
		taskId: 'task-1',
		title: 'Find the price',
		state: 'running',
		sessionKey: '',
		...overrides,
	};
}

function render(
	taskList: CloudBrowserTask[],
	openCloudBrowserTab?: (taskId: string) => void,
	views: Record<string, CloudBrowserLiveView> = {},
) {
	return renderComponent({
		global: {
			provide: {
				openCloudBrowserTab,
				[CloudBrowserTasksKey as symbol]: computed(() => taskList),
				[CloudBrowserLiveViewsKey as symbol]: reactive(new Map(Object.entries(views))),
			},
		},
	});
}

describe('InstanceAiCloudBrowserUserActionPanel', () => {
	it('shows nothing when no task waits for the user', () => {
		const { queryByTestId } = render([makeTask(), makeTask({ taskId: 'task-2' })]);

		expect(queryByTestId('instance-ai-cloud-browser-take-over')).not.toBeInTheDocument();
		expect(queryByTestId('instance-ai-cloud-browser-user-action-panel')).not.toBeInTheDocument();
	});

	it("shows one row, named after the agent's request, for each task that waits for the user", () => {
		const { getAllByTestId, getByText, queryByText } = render([
			makeTask({ taskId: 'task-1', title: 'Read the invoice', userAction: { reason: 'Log in' } }),
			makeTask({ taskId: 'task-2', title: 'Find the price' }),
			makeTask({ taskId: 'task-3', title: 'Check the order', userAction: { reason: 'Captcha' } }),
		]);

		expect(getAllByTestId('instance-ai-cloud-browser-take-over')).toHaveLength(2);
		expect(getByText('Log in')).toBeInTheDocument();
		expect(getByText('Captcha')).toBeInTheDocument();
		expect(queryByText('Browser · Find the price')).not.toBeInTheDocument();
	});

	it('offers to open the browser when the request comes with control', () => {
		const { getByTestId } = render([
			makeTask({ userAction: { reason: 'Sign in to Ledgerly.', userHasControl: true } }),
		]);

		expect(getByTestId('instance-ai-cloud-browser-take-over')).toHaveTextContent('Open browser');
	});

	it('offers to open the browser, not to take over, after the user took over', () => {
		const { getByTestId } = render(
			[makeTask({ userAction: { reason: 'Sign in to Ledgerly.' } })],
			undefined,
			{
				'task-1': {
					status: 'live',
					liveViewUrl: 'https://live.example.com/1',
					windowId: 'window-1',
					userHasTakenOver: true,
				},
			},
		);

		expect(getByTestId('instance-ai-cloud-browser-take-over')).toHaveTextContent('Open browser');
	});

	it.each([
		['after the task', 'Read the invoice', 'Browser · Read the invoice'],
		['"Browser" when the task has no title', '', 'Browser'],
	])('names a row without a request %s', (_, title, rowTitle) => {
		const { getByText } = render([makeTask({ title, userAction: { reason: '' } })]);

		expect(getByText(rowTitle)).toBeInTheDocument();
	});

	it('opens the browser tab of the task when the user clicks "Take over"', async () => {
		const openCloudBrowserTab = vi.fn();
		const { getAllByTestId } = render(
			[
				makeTask({ taskId: 'task-1' }),
				makeTask({ taskId: 'task-2', userAction: { reason: 'Log in, please' } }),
			],
			openCloudBrowserTab,
		);

		await fireEvent.click(getAllByTestId('instance-ai-cloud-browser-take-over')[0]);

		expect(openCloudBrowserTab).toHaveBeenCalledWith('task-2');
	});
});
