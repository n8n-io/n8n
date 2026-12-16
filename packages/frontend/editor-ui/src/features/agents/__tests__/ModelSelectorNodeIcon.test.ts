import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

import ModelSelectorNodeIcon from '@/features/agents/components/model-selector/ModelSelectorNodeIcon.vue';

const nodeTypes = vi.hoisted(() => ({
	value: {} as Record<string, { icon?: string; iconUrl?: string }>,
}));
const credentialTypes = vi.hoisted(() => ({
	value: {} as Record<string, { icon?: string; iconUrl?: string; extends?: string[] }>,
}));

vi.mock('@/app/stores/nodeTypes.store', () => ({
	useNodeTypesStore: () => ({ getNodeType: (name: string) => nodeTypes.value[name] ?? null }),
}));
vi.mock('@/features/credentials/credentials.store', () => ({
	useCredentialsStore: () => ({
		getCredentialTypeByName: (name: string) => credentialTypes.value[name],
	}),
}));
vi.mock('@/app/components/NodeIcon.vue', () => ({
	default: { name: 'NodeIcon', props: ['nodeType', 'size'], template: '<i data-icon="node" />' },
}));
vi.mock('@/features/credentials/components/CredentialIcon.vue', () => ({
	default: {
		name: 'CredentialIcon',
		props: ['credentialTypeName', 'size'],
		template: '<i data-icon="credential" />',
	},
}));
vi.mock('@n8n/design-system', () => ({
	N8nIcon: { name: 'N8nIcon', props: ['icon', 'size'], template: '<i :data-icon="icon" />' },
}));

function renderedIcon(nodeTypeName: string) {
	const wrapper = mount(ModelSelectorNodeIcon, {
		props: { nodeTypeName, credentialTypeName: 'gatewayApi', pixelSize: 16, iconSize: 'large' },
	});
	return wrapper.find('i').attributes('data-icon');
}

describe('ModelSelectorNodeIcon', () => {
	it.each<{
		case: string;
		nodes: typeof nodeTypes.value;
		credentials: typeof credentialTypes.value;
		expected: string;
	}>([
		{
			case: 'the node icon when the node has one',
			nodes: { 'CUSTOM.gateway': { icon: 'file:gateway.svg' } },
			credentials: { gatewayApi: { icon: 'file:key.svg' } },
			expected: 'node',
		},
		{
			case: 'the credential icon when only the credential has one',
			nodes: { 'CUSTOM.gateway': {} },
			credentials: { gatewayApi: { iconUrl: 'icons/key.svg' } },
			expected: 'credential',
		},
		{
			case: 'the credential icon when the credential gets it from a parent type',
			nodes: { 'CUSTOM.gateway': {} },
			credentials: { gatewayApi: { extends: ['baseApi'] }, baseApi: { icon: 'file:key.svg' } },
			expected: 'credential',
		},
		{
			case: 'a generic icon when neither has one',
			nodes: { 'CUSTOM.gateway': {} },
			credentials: { gatewayApi: {} },
			expected: 'box',
		},
	])('shows $case', ({ nodes, credentials, expected }) => {
		nodeTypes.value = nodes;
		credentialTypes.value = credentials;

		expect(renderedIcon('CUSTOM.gateway')).toBe(expected);
	});
});
