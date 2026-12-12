import { describe, expect, it } from 'vitest';

import { missingRequiredFieldIssues } from './validationIssues';

describe('missingRequiredFieldIssues', () => {
	it('names the instructions and the model when both are empty', () => {
		expect(missingRequiredFieldIssues({ instructions: '  ', model: '' })).toEqual([
			{ code: 'missing_required', path: 'instructions', capability: { kind: 'agent' } },
			{ code: 'missing_required', path: 'model', capability: { kind: 'agent' } },
		]);
	});

	it('names only what is missing', () => {
		expect(
			missingRequiredFieldIssues({ instructions: 'Help', model: '' }).map(({ path }) => path),
		).toEqual(['model']);
		expect(missingRequiredFieldIssues({ instructions: 'Help', model: 'openai/gpt-4o' })).toEqual(
			[],
		);
	});
});
