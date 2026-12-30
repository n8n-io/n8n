import { createTestingPinia } from '@pinia/testing';
import { fireEvent, waitFor } from '@testing-library/vue';

import { createComponentRenderer } from '@/__tests__/render';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';

import type { SlackTarget } from '@/experiments/forceFirstWorkflow/workflows/dailyInboxDigest';
import FirstWorkflowChannelCard from './FirstWorkflowChannelCard.vue';

const renderComponent = createComponentRenderer(FirstWorkflowChannelCard);

const credential = { id: 'cred-2', name: 'Slack account' };

type Page = Awaited<ReturnType<ReturnType<typeof useNodeTypesStore>['getResourceLocatorResults']>>;

/** Renders the card, and answers the lookups of the Slack node with one page after the other. */
const renderCard = (kind: SlackTarget['kind'], pages: Array<Page | Error>) => {
	const pinia = createTestingPinia();
	const nodeTypesStore = useNodeTypesStore(pinia);
	const lookup = vi.mocked(nodeTypesStore.getResourceLocatorResults);

	pages.forEach((page) => {
		if (page instanceof Error) lookup.mockRejectedValueOnce(page);
		else lookup.mockResolvedValueOnce(page);
	});
	lookup.mockResolvedValue({ results: [] });

	return {
		nodeTypesStore,
		...renderComponent({ props: { kind, credential, workflowId: 'wf-1' }, pinia }),
	};
};

describe('FirstWorkflowChannelCard', () => {
	it('asks Slack for the channels, and only for the channels', async () => {
		const { nodeTypesStore, getByTestId } = renderCard('channel', [
			{ results: [{ name: 'general', value: 'C1' }] },
		]);

		await waitFor(() => expect(getByTestId('first-workflow-channel-select')).toBeInTheDocument());

		expect(nodeTypesStore.getResourceLocatorResults).toHaveBeenCalledTimes(1);
		expect(nodeTypesStore.getResourceLocatorResults).toHaveBeenCalledWith(
			expect.objectContaining({
				methodName: 'getChannels',
				path: 'channelId',
				credentials: { slackOAuth2Api: credential },
				workflowId: 'wf-1',
			}),
		);
	});

	it('asks Slack for the people, and only for the people', async () => {
		const { nodeTypesStore, getByTestId } = renderCard('user', [
			{ results: [{ name: 'Ada', value: 'U1' }] },
		]);

		await waitFor(() => expect(getByTestId('first-workflow-channel-select')).toBeInTheDocument());

		expect(nodeTypesStore.getResourceLocatorResults).toHaveBeenCalledTimes(1);
		expect(nodeTypesStore.getResourceLocatorResults).toHaveBeenCalledWith(
			expect.objectContaining({ methodName: 'getUsers', path: 'user' }),
		);
	});

	it('reads every page of the list', async () => {
		const { nodeTypesStore, getByTestId } = renderCard('channel', [
			{ results: [{ name: 'a', value: 'C1' }], paginationToken: 'next' },
			{ results: [{ name: 'b', value: 'C2' }] },
		]);

		await waitFor(() => expect(getByTestId('first-workflow-channel-select')).toBeInTheDocument());

		expect(nodeTypesStore.getResourceLocatorResults).toHaveBeenCalledTimes(2);
		expect(nodeTypesStore.getResourceLocatorResults).toHaveBeenLastCalledWith(
			expect.objectContaining({ paginationToken: 'next' }),
		);
	});

	it('shows an error when the list does not load', async () => {
		const { getByTestId } = renderCard('channel', [new Error('failed')]);

		await waitFor(() => expect(getByTestId('first-workflow-channel-error')).toBeInTheDocument());
	});

	it('shows a message when the list is empty', async () => {
		const { getByTestId } = renderCard('user', [{ results: [] }]);

		await waitFor(() => expect(getByTestId('first-workflow-channel-empty')).toBeInTheDocument());
	});

	it('keeps the confirm button enabled, and says what is missing when nothing is chosen', async () => {
		const { getByTestId, queryByTestId } = renderCard('channel', [
			{ results: [{ name: 'general', value: 'C1' }] },
		]);
		await waitFor(() => expect(getByTestId('first-workflow-channel-confirm')).toBeInTheDocument());

		expect(getByTestId('first-workflow-channel-confirm')).toBeEnabled();
		expect(queryByTestId('first-workflow-channel-no-choice')).not.toBeInTheDocument();

		await fireEvent.click(getByTestId('first-workflow-channel-confirm'));

		expect(getByTestId('first-workflow-channel-no-choice')).toHaveTextContent(
			'Choose a channel first.',
		);
	});

	it('has no way to skip', async () => {
		const { getByTestId, queryByTestId } = renderCard('channel', [{ results: [] }]);

		await waitFor(() => expect(getByTestId('first-workflow-channel-empty')).toBeInTheDocument());

		expect(queryByTestId('first-workflow-channel-skip')).not.toBeInTheDocument();
	});
});
