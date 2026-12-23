import { createTestingPinia } from '@pinia/testing';
import type { INodeTypeDescription } from 'n8n-workflow';
import { setActivePinia } from 'pinia';
import { effectScope, nextTick, ref } from 'vue';

import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { mockedStore } from '@/__tests__/utils';

import { useChatTokenLogo } from './useChatTokenLogo';

const ACTION = 'n8n-resource://gateway-action/n8n-connect-read-web-page';
const WORKFLOW = 'n8n-resource://workflow/1';

describe('useChatTokenLogo', () => {
	let nodeTypesStore: ReturnType<typeof mockedStore<typeof useNodeTypesStore>>;
	const scope = effectScope();

	beforeEach(() => {
		setActivePinia(createTestingPinia());
		nodeTypesStore = mockedStore(useNodeTypesStore);
		nodeTypesStore.getNodeType = (name: string) =>
			name === '@n8n/mcp-registry.n8nConnectReadWebPage'
				? ({ name, iconUrl: 'https://example.com/logo.svg' } as INodeTypeDescription)
				: null;
	});

	afterAll(() => scope.stop());

	it('gives the logo of an action only', () => {
		const logo = scope.run(() => useChatTokenLogo(() => ''))!;

		expect(logo(ACTION)).toBe('https://example.com/logo.svg');
		expect(logo('n8n-resource://gateway-action/unknown-action')).toBeUndefined();
		expect(logo(WORKFLOW)).toBeUndefined();
	});

	it('loads the node types only for a text with an action', async () => {
		const text = ref(`Fix [@Orders](${WORKFLOW})`);
		scope.run(() => useChatTokenLogo(() => text.value));
		expect(nodeTypesStore.loadNodeTypesIfNotLoaded).not.toHaveBeenCalled();

		text.value += ` with [@Read web page](${ACTION})`;
		await nextTick();
		expect(nodeTypesStore.loadNodeTypesIfNotLoaded).toHaveBeenCalledTimes(1);
	});
});
