import { describe, expect, it } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';

import CollectionStorageNotice from './CollectionStorageNotice.vue';

const MB = 1024 * 1024;
const LIMIT = 10 * MB;
const agent = (name: string, usedBytes: number) => ({
	id: name,
	name,
	projectId: 'p1',
	usedBytes,
});
const render = createComponentRenderer(CollectionStorageNotice, {
	props: { collectionBytes: 2 * MB, limitBytes: LIMIT, agents: [] },
});

describe('CollectionStorageNotice', () => {
	it('shows the usage of the collection while everything has room', () => {
		const { getByTestId, queryByTestId } = render({
			props: { agents: [agent('Support agent', 5 * MB)] },
		});

		expect(getByTestId('collection-storage-usage')).toHaveTextContent('2 MB of 10 MB used');
		expect(queryByTestId('collection-storage-near')).not.toBeInTheDocument();
	});

	it('shows a collection below 1 MB in KB, not as 0 MB', () => {
		const { getByTestId } = render({ props: { collectionBytes: 125 } });

		expect(getByTestId('collection-storage-usage')).toHaveTextContent('1 KB of 10 MB used');
	});

	it('keeps the usage line next to a warning', () => {
		const { getByTestId } = render({ props: { collectionBytes: 9.5 * MB } });

		expect(getByTestId('collection-storage-usage')).toHaveTextContent('9.5 MB of 10 MB used');
		expect(getByTestId('collection-storage-near')).toBeInTheDocument();
	});

	it('warns when the collection is near its limit', () => {
		const { getByTestId } = render({ props: { collectionBytes: LIMIT } });

		expect(getByTestId('collection-storage-near')).toHaveTextContent(
			'This collection uses 10 MB of its 10 MB storage limit.',
		);
	});

	it('warns about agents that reached their limit and agents close to it', () => {
		const { getByTestId } = render({
			props: {
				agents: [
					agent('Support agent', LIMIT),
					agent('Sales agent', 9 * MB),
					agent('Ops agent', 9.5 * MB),
					agent('Docs agent', MB),
				],
			},
		});

		const notice = getByTestId('collection-storage-near');
		expect(notice).toHaveTextContent(
			'Support agent reached its 10 MB storage limit, so no new files fit.',
		);
		expect(notice).toHaveTextContent(
			'These agents are close to their 10 MB storage limit, so larger uploads may not fit: Sales agent, Ops agent.',
		);
		expect(notice).not.toHaveTextContent('Docs agent');
	});

	it('shows an error that names the agents over their limit, and leaves out the near ones', () => {
		const { getByTestId, queryByTestId } = render({
			props: { agents: [agent('Support agent', LIMIT + 1), agent('Sales agent', LIMIT)] },
		});

		const notice = getByTestId('collection-storage-over');
		expect(notice).toHaveTextContent(
			'Support agent went over its 10 MB storage limit. Until someone removes files or collections from it, its knowledge is off in the test chat and publishing is blocked.',
		);
		expect(notice).not.toHaveTextContent('Sales agent');
		expect(queryByTestId('collection-storage-near')).not.toBeInTheDocument();
	});

	it('names three agents and counts the rest', () => {
		const { getByTestId } = render({
			props: {
				agents: Array.from({ length: 5 }, (_, index) => agent(`Agent ${index + 1}`, LIMIT + 1)),
			},
		});

		expect(getByTestId('collection-storage-over')).toHaveTextContent(
			'These agents went over their 10 MB storage limit: Agent 1, Agent 2, Agent 3 and 2 more agents.',
		);
	});

	it('shows both the collection and its agents when they went over', () => {
		const { getByTestId } = render({
			props: { collectionBytes: LIMIT + 1, agents: [agent('Support agent', LIMIT + 1)] },
		});

		const notice = getByTestId('collection-storage-over');
		expect(notice).toHaveTextContent(
			'This collection went over its 10 MB storage limit. Remove files to upload more.',
		);
		expect(notice).toHaveTextContent('Support agent went over its 10 MB storage limit.');
	});
});
