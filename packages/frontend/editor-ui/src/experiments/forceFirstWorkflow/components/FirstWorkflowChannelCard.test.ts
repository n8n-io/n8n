import { createTestingPinia } from '@pinia/testing';
import { fireEvent, waitFor } from '@testing-library/vue';

import { createComponentRenderer } from '@/__tests__/render';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';

import FirstWorkflowChannelCard from './FirstWorkflowChannelCard.vue';

const renderComponent = createComponentRenderer(FirstWorkflowChannelCard);

const credential = { id: 'cred-2', name: 'Slack account' };

type Pages = Array<
	Awaited<ReturnType<ReturnType<typeof useNodeTypesStore>['getResourceLocatorResults']>>
>;

/** Renders the card, and lets the store answer with one page of results after the other. */
const renderCard = (pages: Pages, failure?: Error) => {
	const pinia = createTestingPinia();
	const nodeTypesStore = useNodeTypesStore(pinia);
	const mock = vi.mocked(nodeTypesStore.getResourceLocatorResults);

	if (failure) mock.mockRejectedValue(failure);
	else pages.forEach((page) => mock.mockResolvedValueOnce(page));

	return {
		nodeTypesStore,
		...renderComponent({ props: { credential, workflowId: 'wf-1' }, pinia }),
	};
};

describe('FirstWorkflowChannelCard', () => {
	it('asks Slack for the channels of the connected account', async () => {
		const { nodeTypesStore, getByTestId } = renderCard([
			{ results: [{ name: 'general', value: 'C1' }] },
		]);

		await waitFor(() => expect(getByTestId('first-workflow-channel-select')).toBeInTheDocument());

		expect(nodeTypesStore.getResourceLocatorResults).toHaveBeenCalledWith(
			expect.objectContaining({
				methodName: 'getChannels',
				path: 'channelId',
				credentials: { slackOAuth2Api: credential },
				workflowId: 'wf-1',
			}),
		);
	});

	it('reads every page of channels', async () => {
		const { nodeTypesStore, getByTestId } = renderCard([
			{ results: [{ name: 'a', value: 'C1' }], paginationToken: 'next' },
			{ results: [{ name: 'b', value: 'C2' }] },
		]);

		await waitFor(() => expect(getByTestId('first-workflow-channel-select')).toBeInTheDocument());

		expect(nodeTypesStore.getResourceLocatorResults).toHaveBeenCalledTimes(2);
		expect(nodeTypesStore.getResourceLocatorResults).toHaveBeenLastCalledWith(
			expect.objectContaining({ paginationToken: 'next' }),
		);
	});

	it('shows an error when the channels do not load', async () => {
		const { getByTestId } = renderCard([], new Error('failed'));

		await waitFor(() => expect(getByTestId('first-workflow-channel-error')).toBeInTheDocument());
	});

	it('shows a message when there are no channels', async () => {
		const { getByTestId } = renderCard([{ results: [] }]);

		await waitFor(() => expect(getByTestId('first-workflow-channel-empty')).toBeInTheDocument());
	});

	it('lets the user skip', async () => {
		const { getByTestId, emitted } = renderCard([{ results: [] }]);

		await fireEvent.click(getByTestId('first-workflow-channel-skip'));

		expect(emitted('skip')).toHaveLength(1);
	});
});
