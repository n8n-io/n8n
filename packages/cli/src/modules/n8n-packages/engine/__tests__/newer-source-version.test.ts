import { z } from 'zod';

import { newerSourceVersionHint, unknownFieldsHint } from '../newer-source-version';

describe('newerSourceVersionHint', () => {
	it('tells the user to update when the source runs a newer n8n', () => {
		expect(newerSourceVersionHint('2.52.0', '2.51.3')).toBe(
			' The package comes from n8n 2.52.0, which is newer than this instance (2.51.3). Update this instance to apply the package.',
		);
	});

	it('treats a release as newer than its own prerelease', () => {
		expect(newerSourceVersionHint('2.52.0', '2.52.0-beta.1')).toContain('newer than this instance');
	});

	it.each([
		['2.51.3', '2.51.3'],
		['2.50.0', '2.51.3'],
		[undefined, '2.51.3'],
		['not-a-version', '2.51.3'],
	])('adds nothing for source %s on instance %s', (source, instance) => {
		expect(newerSourceVersionHint(source, instance)).toBe('');
	});
});

describe('unknownFieldsHint', () => {
	const schema = z.object({ id: z.string() }).strict();
	const errorFor = (input: unknown) => {
		const result = schema.safeParse(input);
		if (result.success) throw new Error('expected a validation error');
		return result.error;
	};

	it('names the unknown fields and both fixes', () => {
		expect(unknownFieldsHint(errorFor({ id: 'a', futureKey: true, otherKey: 1 }))).toBe(
			' This n8n version does not know the fields futureKey, otherKey. If the package comes from a newer n8n version, update this instance. If someone edited the file, remove the fields.',
		);
	});

	it('adds nothing for other validation errors', () => {
		expect(unknownFieldsHint(errorFor({ id: 1 }))).toBe('');
	});
});
