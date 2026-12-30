import { Container } from '@n8n/di';

import { ModelUsageConfig } from '../model-usage.config';

beforeEach(() => {
	Container.reset();
	delete process.env.N8N_MODEL_USAGE_ENABLED;
	delete process.env.N8N_MODEL_USAGE_RETENTION_DAYS;
});

afterAll(() => {
	delete process.env.N8N_MODEL_USAGE_ENABLED;
	delete process.env.N8N_MODEL_USAGE_RETENTION_DAYS;
});

describe('ModelUsageConfig', () => {
	it('is off by default', () => {
		expect(Container.get(ModelUsageConfig).enabled).toBe(false);
	});

	it('turns on from the environment', () => {
		process.env.N8N_MODEL_USAGE_ENABLED = 'true';

		expect(Container.get(ModelUsageConfig).enabled).toBe(true);
	});

	it('keeps calls for 31 days by default', () => {
		expect(Container.get(ModelUsageConfig).retentionDays).toBe(31);
	});

	it.each(['1', '90', '36500'])('reads a retention of %s days from the environment', (value) => {
		process.env.N8N_MODEL_USAGE_RETENTION_DAYS = value;

		expect(Container.get(ModelUsageConfig).retentionDays).toBe(Number(value));
	});

	it.each(['0', '-1', 'abc', '1.5', '36501'])(
		'falls back to 31 days with a warning when given %s',
		(value) => {
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			process.env.N8N_MODEL_USAGE_RETENTION_DAYS = value;

			expect(Container.get(ModelUsageConfig).retentionDays).toBe(31);
			expect(warn).toHaveBeenCalledWith(
				expect.stringContaining('Invalid value for N8N_MODEL_USAGE_RETENTION_DAYS'),
			);
			warn.mockRestore();
		},
	);
});
