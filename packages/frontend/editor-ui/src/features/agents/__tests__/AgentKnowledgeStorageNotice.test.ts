import { describe, expect, it, vi } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import AgentKnowledgeStorageNotice from '@/features/agents/components/AgentKnowledgeStorageNotice.vue';

vi.mock('@n8n/i18n', () => {
	const i18n = {
		baseText: (key: string, options?: { interpolate?: Record<string, string> }) =>
			`${key} ${Object.values(options?.interpolate ?? {}).join('|')}`,
	};
	return { useI18n: () => i18n, i18n, i18nInstance: { install: vi.fn() } };
});

const MB = 1024 * 1024;
const render = createComponentRenderer(AgentKnowledgeStorageNotice, {
	props: {
		state: 'ok',
		ownBytes: 300 * MB,
		collectionsBytes: 600 * MB,
		usedBytes: 900 * MB,
		limitBytes: 1536 * MB,
		availableBytes: 636 * MB,
	},
});

describe('AgentKnowledgeStorageNotice', () => {
	it('shows the usage line with the parts while there is room left', () => {
		const { getByTestId, queryByTestId } = render();

		expect(getByTestId('agent-storage-usage')).toHaveTextContent(
			'agents.builder.storage.usage 900 MB|1.5 GB|300 MB|600 MB',
		);
		expect(queryByTestId('agent-storage-near')).not.toBeInTheDocument();
	});

	it('shows sizes below 1 MB in KB, not as 0 MB', () => {
		const { getByTestId } = render({
			props: { ownBytes: 125, collectionsBytes: 600 * 1024, usedBytes: 600 * 1024 + 125 },
		});

		expect(getByTestId('agent-storage-usage')).toHaveTextContent(
			'agents.builder.storage.usage 600 KB|1.5 GB|1 KB|600 KB',
		);
	});

	it('shows only the total when collections are off', () => {
		const { getByTestId } = render({ props: { filesOnly: true } });

		expect(getByTestId('agent-storage-usage')).toHaveTextContent(
			'agents.builder.storage.usageFilesOnly',
		);
	});

	it.each(['near', 'over'] as const)('keeps the usage line next to the %s callout', (state) => {
		const { getByTestId } = render({ props: { state } });

		expect(getByTestId('agent-storage-usage')).toBeInTheDocument();
		expect(getByTestId(`agent-storage-${state}`)).toBeInTheDocument();
	});

	it('shows a warning near the limit', () => {
		const { getByTestId } = render({ props: { state: 'near' } });

		expect(getByTestId('agent-storage-near')).toHaveTextContent(
			'agents.builder.storage.near 900 MB|1.5 GB',
		);
	});

	it('asks to remove files or collections only once the agent is at its limit', () => {
		const { getByTestId } = render({
			props: { state: 'near', usedBytes: 1536 * MB, availableBytes: 0 },
		});

		expect(getByTestId('agent-storage-near')).toHaveTextContent('agents.builder.storage.full');
	});

	it('shows an error above the limit', () => {
		const { getByTestId } = render({ props: { state: 'over' } });

		expect(getByTestId('agent-storage-over')).toHaveTextContent('agents.builder.storage.over');
	});

	it.each([
		{ state: 'near' as const, key: 'agents.builder.storage.fullFilesOnly' },
		{ state: 'over' as const, key: 'agents.builder.storage.overFilesOnly' },
	])('uses the files-only text at $state when collections are off', ({ state, key }) => {
		const { getByTestId } = render({ props: { state, usedBytes: 1536 * MB, filesOnly: true } });

		expect(getByTestId(`agent-storage-${state}`)).toHaveTextContent(key);
	});
});
