import { createTestingPinia } from '@pinia/testing';
import { fireEvent, waitFor } from '@testing-library/vue';

import { createComponentRenderer } from '@/__tests__/render';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';

import FirstWorkflowChannelCard from './FirstWorkflowChannelCard.vue';

const renderComponent = createComponentRenderer(FirstWorkflowChannelCard);

const credential = { id: 'cred-2', name: 'Slack account' };

type Page = Awaited<ReturnType<ReturnType<typeof useNodeTypesStore>['getResourceLocatorResults']>>;

interface Lookups {
	/** Pages for `getChannels`, one after the other. An `Error` makes the lookup fail. */
	getChannels?: Array<Page | Error>;
	getUsers?: Array<Page | Error>;
}

/** Renders the card, and answers each lookup of the Slack node from its own list of pages. */
const renderCard = (lookups: Lookups) => {
	const pinia = createTestingPinia();
	const nodeTypesStore = useNodeTypesStore(pinia);
	const calls = { getChannels: 0, getUsers: 0 };

	vi.mocked(nodeTypesStore.getResourceLocatorResults).mockImplementation(async (request) => {
		const method = request.methodName === 'getUsers' ? 'getUsers' : 'getChannels';
		const page = lookups[method]?.[calls[method]++] ?? { results: [] };
		if (page instanceof Error) throw page;
		return await Promise.resolve(page);
	});

	return {
		nodeTypesStore,
		...renderComponent({ props: { credential, workflowId: 'wf-1' }, pinia }),
	};
};

describe('FirstWorkflowChannelCard', () => {
	it('asks Slack for the channels and the people of the connected account', async () => {
		const { nodeTypesStore, getByTestId } = renderCard({
			getChannels: [{ results: [{ name: 'general', value: 'C1' }] }],
			getUsers: [{ results: [{ name: 'Ada', value: 'U1' }] }],
		});

		await waitFor(() => expect(getByTestId('first-workflow-channel-select')).toBeInTheDocument());

		expect(nodeTypesStore.getResourceLocatorResults).toHaveBeenCalledWith(
			expect.objectContaining({
				methodName: 'getChannels',
				path: 'channelId',
				credentials: { slackOAuth2Api: credential },
				workflowId: 'wf-1',
			}),
		);
		expect(nodeTypesStore.getResourceLocatorResults).toHaveBeenCalledWith(
			expect.objectContaining({ methodName: 'getUsers', path: 'user' }),
		);
	});

	it('reads every page of a list', async () => {
		const { nodeTypesStore, getByTestId } = renderCard({
			getChannels: [
				{ results: [{ name: 'a', value: 'C1' }], paginationToken: 'next' },
				{ results: [{ name: 'b', value: 'C2' }] },
			],
		});

		await waitFor(() => expect(getByTestId('first-workflow-channel-select')).toBeInTheDocument());

		expect(nodeTypesStore.getResourceLocatorResults).toHaveBeenCalledWith(
			expect.objectContaining({ methodName: 'getChannels', paginationToken: 'next' }),
		);
	});

	it('still offers the channels when the people do not load', async () => {
		const { getByTestId, queryByTestId } = renderCard({
			getChannels: [{ results: [{ name: 'general', value: 'C1' }] }],
			getUsers: [new Error('missing_scope')],
		});

		await waitFor(() => expect(getByTestId('first-workflow-channel-select')).toBeInTheDocument());

		expect(queryByTestId('first-workflow-channel-error')).not.toBeInTheDocument();
	});

	it('shows an error when neither list loads', async () => {
		const { getByTestId } = renderCard({
			getChannels: [new Error('failed')],
			getUsers: [new Error('failed')],
		});

		await waitFor(() => expect(getByTestId('first-workflow-channel-error')).toBeInTheDocument());
	});

	it('shows a message when there are no people and no channels', async () => {
		const { getByTestId } = renderCard({});

		await waitFor(() => expect(getByTestId('first-workflow-channel-empty')).toBeInTheDocument());
	});

	it('lets the user skip', async () => {
		const { getByTestId, emitted } = renderCard({});

		await fireEvent.click(getByTestId('first-workflow-channel-skip'));

		expect(emitted('skip')).toHaveLength(1);
	});
});
