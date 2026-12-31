import { z } from 'zod';

import { parseString } from '../../src/parsers/parse-string';

describe('parseString', () => {
	const run = (schema: z.ZodType, data: unknown) => schema.safeParse(data);

	test('DateTime format', () => {
		const datetime = '2018-11-13T20:20:39Z';

		const code = parseString({
			type: 'string',
			format: 'date-time',
			errorMessage: { format: 'hello' },
		});

		expect(run(code, datetime)).toEqual({ success: true, data: datetime });
		expect(run(code, 'nope').error?.issues[0].message).toBe('hello');
		expect(z.toJSONSchema(code)).toMatchObject({ type: 'string', format: 'date-time' });
	});

	test.each([
		['date-time', '2018-11-13T20:20Z'],
		['date-time', '2018-11-13T20:20:39+0100'],
		['ipv6', 'fe80::1%eth0'],
		['ip', 'fe80::1%eth0'],
		['duration', 'P0.5D'],
		['duration', 'P-1D'],
	])('accepts %s %s like zod 3', (format, value) => {
		expect(parseString({ type: 'string', format }).safeParse(value).success).toBe(true);
	});

	test('counts string length in UTF-16 code units like zod 3', () => {
		const schema = parseString({ type: 'string', minLength: 2, maxLength: 2 });

		expect(schema.safeParse('😀').success).toBe(true);
		expect(schema.safeParse('a').success).toBe(false);
		expect(schema.safeParse('abc').success).toBe(false);
		expect(z.toJSONSchema(schema)).toMatchObject({ minLength: 2, maxLength: 2 });
	});

	const toJsonSchema = (schema: object) => {
		const { $schema, ...jsonSchema } = z.toJSONSchema(parseString({ type: 'string', ...schema }));
		return jsonSchema;
	};

	test.each([
		[{ format: 'email' }, { format: 'email' }],
		[
			{ format: 'email', pattern: 'x' },
			{ format: 'email', pattern: 'x' },
		],
		[{ format: 'uuid' }, { format: 'uuid' }],
		[{ format: 'date' }, { format: 'date' }],
		[{ format: 'time' }, { format: 'time' }],
		[{ format: 'ipv4' }, { format: 'ipv4' }],
		[{ format: 'binary' }, { contentEncoding: 'base64' }],
		[{ contentEncoding: 'base64' }, { contentEncoding: 'base64' }],
		[
			{ format: 'email', contentEncoding: 'base64' },
			{ format: 'email', contentEncoding: 'base64' },
		],
		[{ format: 'binary', contentEncoding: 'base64' }, { contentEncoding: 'base64' }],
	])('writes %j to JSON Schema like zod 3', (schema, expected) => {
		expect(toJsonSchema(schema)).toEqual({ type: 'string', ...expected });
	});

	test.each([
		['email', 'x', 'Invalid email'],
		['uuid', 'x', 'Invalid uuid'],
		['date', 'x', 'Invalid date'],
		['time', 'x', 'Invalid time'],
		['ipv4', 'x', 'Invalid ip'],
		['binary', '!', 'Invalid base64'],
	])('rejects format %s value %s with the zod 3 message', (format, value, message) => {
		expect(parseString({ type: 'string', format }).safeParse(value).error?.issues[0].message).toBe(
			message,
		);
	});

	test.each([
		['email', 'a@b.co'],
		['uuid', '00000000-0000-0000-0000-000000000000'],
		['date', '2024-02-29'],
		['time', '10:20:30'],
		['ipv4', '192.168.0.1'],
		['binary', 'aGk='],
	])('accepts format %s value %s', (format, value) => {
		expect(parseString({ type: 'string', format }).safeParse(value).success).toBe(true);
	});

	test('rejects a value that is not base64 with contentEncoding', () => {
		const schema = parseString({
			type: 'string',
			contentEncoding: 'base64',
			errorMessage: { contentEncoding: 'x' },
		});

		expect(schema.safeParse('aGk=').success).toBe(true);
		expect(schema.safeParse('!').error?.issues[0].message).toBe('x');
	});

	test('ip', () => {
		const ip = parseString({ type: 'string', format: 'ip' });

		expect(ip.safeParse('192.168.0.1').success).toBe(true);
		expect(ip.safeParse('2001:db8::1').success).toBe(true);
		expect(ip.safeParse('not an ip').success).toBe(false);

		const ipv6 = parseString({ type: 'string', format: 'ipv6' });
		expect(ipv6.safeParse('2001:db8::1').success).toBe(true);
		expect(ipv6.safeParse('192.168.0.1').success).toBe(false);
	});

	test('uri', () => {
		const uri = parseString({ type: 'string', format: 'uri' });

		expect(uri.safeParse(' https://n8n.io').data).toBe(' https://n8n.io');
		expect(uri.safeParse('not a url').success).toBe(false);
		expect(z.toJSONSchema(uri)).toMatchObject({ type: 'string', format: 'uri' });
	});

	test('duration', () => {
		const duration = parseString({ type: 'string', format: 'duration' });

		expect(duration.safeParse('P1DT2H').success).toBe(true);
		expect(duration.safeParse('1 day').success).toBe(false);
	});

	test('should accept errorMessage', () => {
		const messages = (value: string) =>
			parseString({
				type: 'string',
				format: 'ipv4',
				pattern: 'x',
				minLength: 1,
				maxLength: 2,
				errorMessage: {
					format: 'ayy',
					pattern: 'lmao',
					minLength: 'deez',
					maxLength: 'nuts',
				},
			})
				.safeParse(value)
				.error?.issues.map((issue) => issue.message);

		expect(messages('')).toEqual(['ayy', 'lmao', 'deez']);
		expect(messages('abc')).toEqual(['ayy', 'lmao', 'nuts']);
	});
});
