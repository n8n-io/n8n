import { SourceControlGetStatus } from '../types/source-control-get-status';

describe('SourceControlGetStatus', () => {
	it.each([
		{ value: false, expected: false },
		{ value: 'false', expected: false },
		{ value: true, expected: true },
		{ value: 'true', expected: true },
		{ value: undefined, expected: true },
		{ value: '', expected: true },
		{ value: '1', expected: true },
	])('should parse preferLocalVersion=$value', ({ value, expected }) => {
		const status = new SourceControlGetStatus({
			direction: 'pull',
			preferLocalVersion: value,
			verbose: 'false',
		});

		expect(status.preferLocalVersion).toBe(expected);
		expect(status.verbose).toBe(false);
		expect(status.publicApi).toBe(false);
	});
});
