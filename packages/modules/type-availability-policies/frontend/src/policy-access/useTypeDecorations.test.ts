import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import { createTestingPinia } from '@pinia/testing';
import type { INodeTypeDescription } from 'n8n-workflow';
import { setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useTypeDecorations } from './useTypeDecorations';
import * as api from '../type-availability-policies.api';

vi.mock('../type-availability-policies.api', async (importOriginal) => ({
	...(await importOriginal<typeof api>()),
	fetchNodeTypeSummaries: vi.fn(),
}));

const SLACK = 'n8n-nodes-base.slack';

function nodeType(version: number | number[], displayName: string, hidden = false) {
	return { name: SLACK, version, displayName, hidden } as INodeTypeDescription;
}

describe('useTypeDecorations', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
		vi.mocked(api.fetchNodeTypeSummaries).mockResolvedValue(
			new Map([[SLACK, { displayName: 'Slack from file', hidden: false }]]),
		);
	});

	afterEach(() => {
		capabilityRegistry.clear();
		vi.clearAllMocks();
	});

	it('should read types/nodes.json when the shell reports the data worker off', async () => {
		capabilityRegistry.provide(capabilities.dataWorker, { isEnabled: () => false });
		const decorations = useTypeDecorations('node');

		await decorations.load();

		expect(api.fetchNodeTypeSummaries).toHaveBeenCalled();
		expect(decorations.decorationOf(SLACK).displayName).toBe('Slack from file');
	});

	it('should read the node type summaries from types/nodes.json without the data worker flag', async () => {
		const decorations = useTypeDecorations('node');

		await decorations.load();

		expect(api.fetchNodeTypeSummaries).toHaveBeenCalled();
		expect(decorations.decorationOf(SLACK).displayName).toBe('Slack from file');
	});

	it('should read the node types of the shell, and not types/nodes.json, with the data worker flag', async () => {
		const load = vi.fn(async () => {});
		capabilityRegistry.provide(capabilities.dataWorker, { isEnabled: () => true });
		capabilityRegistry.provide(capabilities.typeDescriptions, {
			load,
			nodeTypes: () => [nodeType(1, 'Slack v1'), nodeType([2, 3], 'Slack v3')],
			toolNodeTypes: async () => [],
			credentialTypeDisplayName: () => undefined,
		});
		const decorations = useTypeDecorations('node');

		await decorations.load();

		expect(load).toHaveBeenCalled();
		expect(api.fetchNodeTypeSummaries).not.toHaveBeenCalled();
		expect(decorations.ready.value).toBe(true);
		expect(decorations.decorationOf(SLACK).displayName).toBe('Slack v3');
	});

	it('should show type names when the shell cannot load the node types', async () => {
		capabilityRegistry.provide(capabilities.dataWorker, { isEnabled: () => true });
		capabilityRegistry.provide(capabilities.typeDescriptions, {
			load: async () => {
				throw new Error('data worker failed');
			},
			nodeTypes: () => [],
			toolNodeTypes: async () => [],
			credentialTypeDisplayName: () => undefined,
		});
		const decorations = useTypeDecorations('node');

		await decorations.load();

		expect(api.fetchNodeTypeSummaries).not.toHaveBeenCalled();
		expect(decorations.ready.value).toBe(true);
		expect(decorations.decorationOf(SLACK).displayName).toBe(SLACK);
	});
});
