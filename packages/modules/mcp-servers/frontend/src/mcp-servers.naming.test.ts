import {
	capabilities,
	capabilityRegistry,
	type CustomMcpServerNamingVariant,
} from '@n8n/frontend-module-sdk';

import {
	getCustomMcpServerNamingVariant,
	getMcpServerNamingText,
	useMcpServerNaming,
} from './mcp-servers.naming';

describe('mcp-servers.naming', () => {
	afterEach(() => {
		capabilityRegistry.clear();
	});

	it('defaults to control when no shell capability is provided', () => {
		expect(getCustomMcpServerNamingVariant()).toBe('control');
		expect(getMcpServerNamingText('tab')).toBe('MCP');
		expect(getMcpServerNamingText('createTitle')).toBe('Create MCP server');
	});

	it('falls back to control when the capability returns an unknown variant', () => {
		capabilityRegistry.provide(
			capabilities.customMcpServerNamingVariant,
			() => 'unexpected' as CustomMcpServerNamingVariant,
		);

		expect(getCustomMcpServerNamingVariant()).toBe('control');
		expect(getMcpServerNamingText('createButton')).toBe('Create MCP server');
	});

	it.each<{
		variant: CustomMcpServerNamingVariant;
		tab: string;
		createTitle: string;
		renameTitle: string;
		emptyHeading: string;
		settingsTitle: string;
	}>([
		{
			variant: 'control',
			tab: 'MCP',
			createTitle: 'Create MCP server',
			renameTitle: 'Rename MCP server',
			emptyHeading: 'Package workflows into an MCP server',
			settingsTitle: 'MCP servers',
		},
		{
			variant: 'mcp_toolkit',
			tab: 'MCP Toolkits',
			createTitle: 'Create MCP toolkit',
			renameTitle: 'Rename MCP toolkit',
			emptyHeading: 'Package workflows into an MCP toolkit',
			settingsTitle: 'MCP toolkits',
		},
		{
			variant: 'mcp',
			tab: 'MCP',
			createTitle: 'Create MCP',
			renameTitle: 'Rename MCP',
			emptyHeading: 'Package workflows into an MCP',
			settingsTitle: 'MCP',
		},
	])(
		'resolves surface labels for variant $variant',
		({ variant, tab, createTitle, renameTitle, emptyHeading, settingsTitle }) => {
			capabilityRegistry.provide(capabilities.customMcpServerNamingVariant, () => variant);
			const naming = useMcpServerNaming();

			expect(naming.currentVariant.value).toBe(variant);
			expect(naming.text('tab')).toBe(tab);
			expect(naming.text('createTitle')).toBe(createTitle);
			expect(naming.text('renameTitle')).toBe(renameTitle);
			expect(naming.text('emptyHeading')).toBe(emptyHeading);
			expect(naming.text('settingsTitle')).toBe(settingsTitle);
		},
	);
});
