import { getSystemPrompt } from '../system-prompt';

describe('getSystemPrompt — read-only instance', () => {
	it('omits the section when the instance is writable', () => {
		expect(getSystemPrompt({})).not.toContain('## Read-Only Instance');
		expect(getSystemPrompt({ branchReadOnly: false })).not.toContain('## Read-Only Instance');
	});

	it.each([undefined, false, true])(
		'blocks skill changes when skill management is enabled: %s',
		(skillManagementEnabled) => {
			const prompt = getSystemPrompt({ branchReadOnly: true, skillManagementEnabled });
			const [blocked, available] = prompt
				.slice(prompt.indexOf('## Read-Only Instance'))
				.split('The following operations remain available:');
			if (skillManagementEnabled)
				expect(blocked).toContain('Creating, editing, and deleting skills');
			else expect(prompt).not.toContain('deleting skills');
			expect(available).not.toContain('deleting skills');
		},
	);

	it.each([undefined, false, true])(
		'only mentions custom MCP server changes when the tool is wired: %s',
		(customMcpServersEnabled) => {
			const prompt = getSystemPrompt({ branchReadOnly: true, customMcpServersEnabled });
			const available = prompt.split('The following operations remain available:')[1];
			if (customMcpServersEnabled)
				expect(available).toContain(
					'Creating, editing, and deleting custom MCP servers and their tools',
				);
			else expect(prompt).not.toContain('custom MCP servers');
		},
	);

	it('allows data table row writes and blocks data table structure changes', () => {
		const prompt = getSystemPrompt({ branchReadOnly: true });
		const [blocked, available] = prompt
			.slice(prompt.indexOf('## Read-Only Instance'))
			.split('The following operations remain available:');

		expect(blocked).toContain(
			'Creating, renaming, or deleting data tables, and adding, renaming, or deleting their columns',
		);
		expect(blocked).not.toContain('rows');
		expect(available).toContain('Inserting, updating, and deleting data table rows');
	});
});
