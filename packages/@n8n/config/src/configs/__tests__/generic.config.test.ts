import { Container } from '@n8n/di';
import type { MockInstance } from 'vitest';

import { GenericConfig } from '../generic.config';

describe('GenericConfig', () => {
	const originalEnv = process.env;
	let consoleWarnMock: MockInstance;

	beforeEach(() => {
		Container.reset();
		process.env = {};
		consoleWarnMock = vi.spyOn(console, 'warn').mockImplementation(() => {});
	});

	afterEach(() => {
		process.env = originalEnv;
		consoleWarnMock.mockRestore();
	});

	it.each(['Australia/Melbourne', 'US/Eastern', '+02:00'])(
		'accepts the timezone %s without a warning',
		(timezone) => {
			process.env.GENERIC_TIMEZONE = timezone;

			expect(Container.get(GenericConfig).timezone).toBe(timezone);
			expect(consoleWarnMock).not.toHaveBeenCalled();
		},
	);

	it('uses the default timezone without a warning when the variable is not set', () => {
		expect(Container.get(GenericConfig).timezone).toBe('America/New_York');
		expect(consoleWarnMock).not.toHaveBeenCalled();
	});

	it.each(['', '  ', '""', '" "'])(
		'warns when the variable is blank (%j) and does not use the default timezone',
		(timezone) => {
			process.env.GENERIC_TIMEZONE = timezone;

			expect(Container.get(GenericConfig).timezone.trim()).toBe('');
			expect(consoleWarnMock).toHaveBeenCalledTimes(1);
			expect(consoleWarnMock).toHaveBeenCalledWith(
				expect.stringContaining('Warning: Invalid timezone for GENERIC_TIMEZONE: "'),
			);
		},
	);

	it.each(['Australia/Melborne', 'UTC+2'])(
		'warns about the invalid timezone "%s" and keeps the value',
		(timezone) => {
			process.env.GENERIC_TIMEZONE = timezone;

			expect(Container.get(GenericConfig).timezone).toBe(timezone);
			expect(consoleWarnMock).toHaveBeenCalledTimes(1);
			expect(consoleWarnMock).toHaveBeenCalledWith(
				expect.stringContaining(`Warning: Invalid timezone for GENERIC_TIMEZONE: "${timezone}".`),
			);
		},
	);
});
