import { getAdditionalOptions } from '../additional-options';

const optionNames = (config: Parameters<typeof getAdditionalOptions>[0]) =>
	getAdditionalOptions(config).options?.map((option) => option.name);

describe('getAdditionalOptions', () => {
	it('should not add thinking options for the Gemini node', () => {
		const names = optionNames({ supportsThinkingBudget: false });

		expect(names).not.toContain('thinkingBudget');
		expect(names).not.toContain('thinkingLevel');
	});

	it('should add only thinkingBudget when the level is not requested', () => {
		const names = optionNames({ supportsThinkingBudget: true });

		expect(names).toContain('thinkingBudget');
		expect(names).not.toContain('thinkingLevel');
	});

	it('should add thinkingLevel when requested', () => {
		expect(optionNames({ supportsThinkingBudget: true, supportsThinkingLevel: true })).toEqual(
			expect.arrayContaining(['thinkingBudget', 'thinkingLevel']),
		);
	});
});
