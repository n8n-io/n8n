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
	it('shows nothing while there is room left', () => {
		const { container } = render();

		expect(container).toHaveTextContent('');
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
