import {
	agentRosterInstructions,
	INSTRUCTIONS_MAX_LENGTH,
} from '../utils/mcp-server-agent-session-tools';

describe('agentRosterInstructions', () => {
	it('keeps the description of the builder and adds one line for each specialist', () => {
		const text = agentRosterInstructions('Finance agents.', [
			{
				toolName: 'invoice_specialist',
				agentName: 'Invoice specialist',
				description: 'Checks supplier invoices. Also sends refunds.',
			},
		]);
		expect(text).toContain('Finance agents.');
		expect(text).toContain('- invoice_specialist: Invoice specialist. Checks supplier invoices.');
		expect(text).not.toContain('Also sends refunds');
		expect(text).toContain('delegate it to that tool');
	});

	it('gives only the description when the server has no specialist', () => {
		expect(agentRosterInstructions('Finance tools.', [])).toBe('Finance tools.');
		expect(agentRosterInstructions(null, [])).toBeUndefined();
	});

	it('shortens the lines before it leaves out specialists', () => {
		const entries = Array.from({ length: 12 }, (_, index) => ({
			toolName: `specialist_${index}`,
			agentName: `Specialist ${index}`,
			description: `${'Handles a long list of very specific requests. '.repeat(4)}`,
		}));
		const text = agentRosterInstructions('Agents.', entries) ?? '';
		expect(text.length).toBeLessThanOrEqual(INSTRUCTIONS_MAX_LENGTH);
		expect(text).toContain('specialist_11');
	});

	it('leaves out specialists only when short lines do not fit', () => {
		const entries = Array.from({ length: 60 }, (_, index) => ({
			toolName: `specialist_with_a_long_name_${index}`,
			agentName: `Specialist ${index}`,
			description: 'Handles requests.',
		}));
		const text = agentRosterInstructions('Agents.', entries) ?? '';
		expect(text.length).toBeLessThanOrEqual(INSTRUCTIONS_MAX_LENGTH);
		expect(text).toMatch(/\.\.\.and \d+ more tools\./);
	});
});
