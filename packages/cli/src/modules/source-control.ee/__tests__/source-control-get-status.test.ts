import { SourceControlGetStatus } from '../types/source-control-get-status';

describe('SourceControlGetStatus', () => {
	// LIGO-1463: preferLocalVersion=false must not be forced to true
	it('should honor string "false" for preferLocalVersion', () => {
		const status = new SourceControlGetStatus({
			direction: 'pull',
			preferLocalVersion: 'false',
			verbose: 'false',
		});

		expect(status.direction).toBe('pull');
		expect(status.preferLocalVersion).toBe(false);
		expect(status.verbose).toBe(false);
		expect(status.publicApi).toBe(false);
	});

	// LIGO-1463: boolean false must also be preserved
	it('should honor boolean false for preferLocalVersion', () => {
		const status = new SourceControlGetStatus({
			direction: 'pull',
			preferLocalVersion: false,
			verbose: false,
		});

		expect(status.direction).toBe('pull');
		expect(status.preferLocalVersion).toBe(false);
		expect(status.verbose).toBe(false);
		expect(status.publicApi).toBe(false);
	});

	it.each([
		['string "true"', 'true'],
		['boolean true', true],
	])('should honor %s for preferLocalVersion', (_label, preferLocalVersion) => {
		const status = new SourceControlGetStatus({
			direction: 'push',
			preferLocalVersion,
			verbose: 'false',
		});

		expect(status.preferLocalVersion).toBe(true);
	});

	it.each([
		['omitted', undefined],
		['empty string', ''],
		['unrecognized string', 'invalid'],
	])('should default preferLocalVersion to true when %s', (_label, preferLocalVersion) => {
		const status = new SourceControlGetStatus({
			direction: 'pull',
			preferLocalVersion,
			verbose: 'false',
		});

		expect(status.preferLocalVersion).toBe(true);
	});

	it.each([
		['string "true"', 'true'],
		['boolean true', true],
	])('should honor %s for verbose', (_label, verbose) => {
		const status = new SourceControlGetStatus({
			direction: 'pull',
			preferLocalVersion: 'false',
			verbose,
		});

		expect(status.verbose).toBe(true);
	});

	it.each([
		['string "false"', 'false'],
		['boolean false', false],
		['omitted', undefined],
		['empty string', ''],
		['unrecognized string', 'invalid'],
	])('should resolve verbose to false when %s', (_label, verbose) => {
		const status = new SourceControlGetStatus({
			direction: 'pull',
			preferLocalVersion: 'false',
			verbose,
		});

		expect(status.verbose).toBe(false);
	});

	it('should apply defaults for direction, verbose, and publicApi', () => {
		const status = new SourceControlGetStatus({});

		expect(status.direction).toBe('push');
		expect(status.preferLocalVersion).toBe(true);
		expect(status.verbose).toBe(false);
		expect(status.publicApi).toBe(false);
	});
});
