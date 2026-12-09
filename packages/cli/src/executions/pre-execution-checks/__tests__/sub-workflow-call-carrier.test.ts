import { inspect } from 'node:util';

import { SubWorkflowCallCarrier } from '../sub-workflow-call-carrier';

describe('SubWorkflowCallCarrier', () => {
	it('returns the value that was set', () => {
		const carrier = new SubWorkflowCallCarrier();

		carrier.set('secret-token');

		expect(carrier.get()).toBe('secret-token');
	});

	it('has no value before one is set', () => {
		expect(new SubWorkflowCallCarrier().get()).toBeUndefined();
	});

	it('hides the value from JSON, string conversion, and inspect output', () => {
		const carrier = new SubWorkflowCallCarrier();
		carrier.set('secret-token');

		expect(JSON.stringify({ carrier })).not.toContain('secret-token');
		expect(String(carrier)).not.toContain('secret-token');
		expect(inspect(carrier, { depth: 5 })).not.toContain('secret-token');
		expect(JSON.stringify(Object.entries(carrier))).not.toContain('secret-token');
	});
});
