import { Container } from '@n8n/di';
import fs from 'fs';
import { z } from 'zod';

import { Config, Env, readBooleanEnvValue, readEnvValue } from '../src/decorators';

vi.mock('fs');
const mockFs = vi.mocked(fs);

describe('decorators', () => {
	const originalEnv = process.env;

	beforeEach(() => {
		Container.reset();
		process.env = {};
		vi.clearAllMocks();
	});

	afterEach(() => {
		process.env = originalEnv;
	});

	it('should throw when explicit typing is missing', () => {
		expect(() => {
			@Config
			class InvalidConfig {
				@Env('STRING_VALUE')
				value = 'string';
			}
			Container.get(InvalidConfig);
		}).toThrow(
			'Invalid decorator metadata on key "value" on InvalidConfig\n Please use explicit typing on all config fields',
		);
	});

	it('should treat a set-but-blank number env value as unset', () => {
		process.env.NUMBER_VALUE = '';
		process.env.OPTIONAL_NUMBER_VALUE = '   ';
		// A coercing schema turns '' into 0 too, so the guard must run before it.
		process.env.SCHEMA_NUMBER_VALUE = '';
		// A blank often arrives quoted (e.g. from a compose env_file), and
		// stripping the quotes can leave inner padding behind.
		process.env.QUOTED_BLANK_NUMBER_VALUE = '""';
		process.env.QUOTED_BLANK_SCHEMA_VALUE = "'  '";

		@Config
		class TestConfig {
			@Env('NUMBER_VALUE')
			value: number = 42;

			@Env('OPTIONAL_NUMBER_VALUE')
			optionalValue?: number;

			@Env('SCHEMA_NUMBER_VALUE', z.coerce.number().int().gte(0))
			schemaValue: number = 30_000;

			@Env('QUOTED_BLANK_NUMBER_VALUE')
			quotedValue: number = 7;

			@Env('QUOTED_BLANK_SCHEMA_VALUE', z.coerce.number().int().gte(0))
			quotedSchemaValue: number = 5_000;
		}

		const config = Container.get(TestConfig);
		expect(config.value).toBe(42);
		expect(config.optionalValue).toBeUndefined();
		expect(config.schemaValue).toBe(30_000);
		expect(config.quotedValue).toBe(7);
		expect(config.quotedSchemaValue).toBe(5_000);
	});

	it('should still parse a quoted number env value', () => {
		process.env.QUOTED_NUMBER_VALUE = '"30"';

		@Config
		class TestConfig {
			@Env('QUOTED_NUMBER_VALUE', z.coerce.number())
			value: number = 1;
		}

		expect(Container.get(TestConfig).value).toBe(30);
	});

	it('should still parse a blank env value for a non-numeric schema field', () => {
		process.env.STRING_SCHEMA_VALUE = '';

		@Config
		class TestConfig {
			@Env('STRING_SCHEMA_VALUE', z.string())
			value: string = 'default';
		}

		expect(Container.get(TestConfig).value).toBe('');
	});

	it('should read value from _FILE env variable', () => {
		const filePath = '/path/to/secret';
		process.env.TEST_VALUE_FILE = filePath;
		mockFs.readFileSync.mockReturnValueOnce('secret-value');

		@Config
		class TestConfig {
			@Env('TEST_VALUE')
			value: string = 'default';
		}

		const config = Container.get(TestConfig);
		expect(config.value).toBe('secret-value');
		expect(mockFs.readFileSync).toHaveBeenCalledWith(filePath, 'utf8');
	});

	it('should warn when _FILE env variable value contains whitespace', () => {
		const filePath = '/path/to/secret';
		process.env.TEST_VALUE_FILE = filePath;
		mockFs.readFileSync.mockReturnValueOnce('secret-value\n');
		const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

		@Config
		class TestConfig {
			@Env('TEST_VALUE')
			value: string = 'default';
		}

		const config = Container.get(TestConfig);
		expect(config.value).toBe('secret-value');
		expect(consoleWarnSpy).toHaveBeenCalledWith(
			expect.stringContaining('TEST_VALUE_FILE contained leading or trailing whitespace'),
		);
		consoleWarnSpy.mockRestore();
	});

	it('should prefer direct env variable over _FILE variant', () => {
		const filePath = '/path/to/secret';
		process.env.TEST_VALUE = 'direct-value';
		process.env.TEST_VALUE_FILE = filePath;

		@Config
		class TestConfig {
			@Env('TEST_VALUE')
			value: string = 'default';
		}

		const config = Container.get(TestConfig);
		expect(config.value).toBe('direct-value');
		expect(mockFs.readFileSync).not.toHaveBeenCalled();
	});

	it('should trim whitespace from a direct env value before parsing it with a zod schema', () => {
		process.env.TEST_VALUE = 'legacy ';

		@Config
		class TestConfig {
			@Env('TEST_VALUE', z.enum(['legacy', 'vm']))
			value: string = 'vm';
		}

		expect(Container.get(TestConfig).value).toBe('legacy');
	});

	it('should strip surrounding quotes from an env value before parsing it with a zod schema', () => {
		process.env.TEST_VALUE = "'legacy'";

		@Config
		class TestConfig {
			@Env('TEST_VALUE', z.enum(['legacy', 'vm']))
			value: string = 'vm';
		}

		expect(Container.get(TestConfig).value).toBe('legacy');
	});

	it('should trim trailing newline from _FILE value before parsing it with a zod schema', () => {
		const filePath = '/path/to/secret';
		process.env.TEST_VALUE_FILE = filePath;
		mockFs.readFileSync.mockReturnValueOnce('legacy\n');
		const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

		@Config
		class TestConfig {
			@Env('TEST_VALUE', z.enum(['legacy', 'vm']))
			value: string = 'vm';
		}

		const config = Container.get(TestConfig);
		expect(config.value).toBe('legacy');
		expect(consoleWarnSpy).toHaveBeenCalledWith(expect.stringContaining('the value was trimmed'));
		consoleWarnSpy.mockRestore();
	});

	describe('readEnvValue', () => {
		it('should return undefined when the env var is not set', () => {
			expect(readEnvValue('TEST_VALUE')).toBeUndefined();
		});

		it('should return the value when set', () => {
			process.env.TEST_VALUE = 'default';

			expect(readEnvValue('TEST_VALUE')).toBe('default');
		});

		it('should strip surrounding quotes and whitespace', () => {
			process.env.TEST_VALUE = ' "default" ';

			expect(readEnvValue('TEST_VALUE')).toBe('default');
		});

		it('should read and trim the _FILE variant', () => {
			process.env.TEST_VALUE_FILE = '/path/to/secret';
			mockFs.readFileSync.mockReturnValueOnce('default\n');
			const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

			expect(readEnvValue('TEST_VALUE')).toBe('default');

			consoleWarnSpy.mockRestore();
		});
	});

	describe('readBooleanEnvValue', () => {
		it('should return undefined when the env var is not set', () => {
			expect(readBooleanEnvValue('TEST_VALUE')).toBeUndefined();
		});

		it.each([
			['true', true],
			['TRUE', true],
			['1', true],
			['false', false],
			['0', false],
		])('should parse %s as %s', (value, expected) => {
			process.env.TEST_VALUE = value;

			expect(readBooleanEnvValue('TEST_VALUE')).toBe(expected);
		});

		it.each([' true', '"true"', 'yes', ''])(
			'should return undefined for %j, which @Env ignores',
			(value) => {
				process.env.TEST_VALUE = value;
				const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

				@Config
				class TestConfig {
					@Env('TEST_VALUE')
					value: boolean = true;
				}

				expect(readBooleanEnvValue('TEST_VALUE')).toBeUndefined();
				expect(Container.get(TestConfig).value).toBe(true);
				consoleWarnSpy.mockRestore();
			},
		);
	});
});
