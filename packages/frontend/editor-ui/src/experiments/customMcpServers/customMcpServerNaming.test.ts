import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';

import { mockedStore } from '@/__tests__/utils';
import { usePostHog } from '@/app/stores/posthog.store';

import { customMcpServerNamingVariant, useCustomMcpServerNaming } from './customMcpServerNaming';

describe('customMcpServerNaming', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
	});

	it.each([
		['control', 'control'],
		['mcp_toolkit', 'mcp_toolkit'],
		['mcp', 'mcp'],
		['unknown_variant', 'control'],
		[true, 'control'],
		[false, 'control'],
		[undefined, 'control'],
	])('maps PostHog value %j to variant %j', (rawVariant, expected) => {
		const posthog = mockedStore(usePostHog);
		posthog.getVariant.mockReturnValue(rawVariant);

		expect(customMcpServerNamingVariant()).toBe(expected);
		expect(posthog.getVariant).toHaveBeenCalledWith('176_custom_mcp_server_naming');
	});

	it.each([
		['control', 'Create MCP server', 'New MCP server'],
		['mcp_toolkit', 'Create MCP toolkit', 'New MCP toolkit'],
		['mcp', 'Create MCP', 'New MCP'],
		[undefined, 'Create MCP server', 'New MCP server'],
	])(
		'resolves naming copy for variant %j',
		(rawVariant, expectedCreateButton, expectedMenuCreate) => {
			mockedStore(usePostHog).getVariant.mockReturnValue(rawVariant);

			const naming = useCustomMcpServerNaming();

			expect(naming.text('createButton')).toBe(expectedCreateButton);
			expect(naming.text('menuCreate')).toBe(expectedMenuCreate);
		},
	);
});
