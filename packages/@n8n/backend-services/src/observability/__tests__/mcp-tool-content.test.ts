import { MAX_TOOL_CONTENT_LENGTH, toToolContent } from '../mcp-tool-content';

const SECRET = 'kept-private-1';

describe('toToolContent', () => {
	it('keeps content without secrets as it is, so that an engineer can repeat the call', () => {
		const content = { id: 7, tags: ['a', null], filter: { owner: 'maya', max_tokens: 5 } };

		expect(JSON.parse(toToolContent(content)!)).toEqual(content);
	});

	it.each([
		['a field', { password: SECRET }],
		['a camelCase field', { botToken: SECRET }],
		['a name with a space', { 'API Key': SECRET }],
		['another name with a space', { 'Private Key': SECRET }],
		['a name that starts with an acronym', { APIToken: SECRET }],
		['a name with an acronym inside', { userAPIToken: SECRET }],
		['the generated name of a form field', { Bot_Token_cf8c0ac6: SECRET }],
		['a row with a name and a value', { headers: [{ name: 'Authorization', value: SECRET }] }],
		['a row with a key and a value', [{ key: 'X-API-Key', stringValue: SECRET }]],
		['a path that ends in a secret name', [{ path: '/options/password', value: SECRET }]],
		['a path to an item of a secret list', [{ path: '/apiKeys/0', value: SECRET }]],
		['a nested field', { a: [{ b: { api_key: SECRET } }] }],
		['a field that holds an object', { credentials: { user: SECRET } }],
		['a field that holds a list', { secret: [SECRET] }],
		['JSON in a text', { content: [{ type: 'text', text: JSON.stringify([{ token: SECRET }]) }] }],
		['JSON in JSON in a text', JSON.stringify({ body: JSON.stringify({ passphrase: SECRET }) })],
		['cut JSON', `{"user": {"password": "${SECRET}", "name": "ma`],
		['cut JSON that ends in the secret', `{"user": {"password": "${SECRET}`],
		['cut JSON with a secret object', `{"credentials": {"user": "${SECRET}"}, "name": "ma`],
		['a row in cut JSON', `[{"name": "Authorization", "value": "${SECRET}"}, {"na`],
		['a row in cut JSON before its name', `[{"stringValue": "${SECRET}", "key": "X-API`],
		['JSON inside other text', `Failed for {"accessToken": "a\\"${SECRET}"}`],
		[
			'JSON text that is too long to parse',
			`{"password":"${SECRET}","x":"${'x'.repeat(1_000_000)}"}`,
		],
		[
			'JSON text that is too long to parse, with a character code in the name',
			`{"pass\\u0077ord":"${SECRET}","x":"${'x'.repeat(1_000_000)}"}`,
		],
		[
			'JSON in JSON text that is too long to parse',
			JSON.stringify({ body: JSON.stringify({ password: SECRET }), x: 'x'.repeat(1_000_000) }),
		],
		['JSON in cut JSON', `{"body": "{\\"password\\": \\"${SECRET}\\"}", "name": "ma`],
		['JSON in JSON inside other text', `Failed for {"body": "{\\"password\\":\\"${SECRET}\\"}"}`],
		[
			'JSON in cut JSON with quotes as character codes',
			`{"body": "{\\u0022password\\u0022:\\u0022${SECRET}\\u0022}", "name": "ma`,
		],
		[
			'a JSON string after other text',
			`400 - ${JSON.stringify(JSON.stringify({ password: SECRET }))}`,
		],
		['content that is too deep to check', nest({ note: SECRET }, 30)],
	])('removes the secret from %s', (_, content) => {
		const text = toToolContent(content);

		expect(text).toContain('[REDACTED]');
		expect(text).not.toContain(SECRET);
	});

	it('keeps names that only look like secret names', () => {
		const content = {
			max_tokens: 5,
			token_count: 6,
			tokenType: 'bearer-like',
			owner_cf8c0ac6: 'maya',
		};

		expect(JSON.parse(toToolContent(content)!)).toEqual(content);
	});

	it('keeps the other fields of a row with a secret value', () => {
		const row = { id: 7, name: 'Authorization', value: SECRET };

		expect(JSON.parse(toToolContent(row)!)).toEqual({ ...row, value: '[REDACTED]' });
	});

	it('keeps the fields next to a removed secret in cut JSON', () => {
		expect(toToolContent('{"password": "x", "owner": "maya", "a')).toContain('maya');
	});

	it('gives only the length of JSON that is too long to parse', () => {
		const text = JSON.stringify({ owner: 'maya', x: 'x'.repeat(1_000_000) });

		expect(toToolContent({ text, page: 2 })).toBe(
			'{"text":"[REDACTED]… [cut, 1000023 characters in total]","page":2}',
		);
	});

	it('keeps the text before JSON that it cannot check', () => {
		const text = 'Order 7 failed: {"owner": "maya", "body": "{\\"id\\": 1}"}';

		expect(JSON.parse(toToolContent(text)!)).toBe(
			'Order 7 failed: {"owner": "maya", "body": "{[REDACTED]',
		);
	});

	it('keeps escaped quotes that are not around a field name', () => {
		const text = 'Failed for {"note": "the \\"blue\\" one"}';

		expect(JSON.parse(toToolContent(text)!)).toBe(text);
	});

	it.each([
		['an argument', { long: 'x'.repeat(20_000) }, 20_000],
		['a tool result', { content: [{ type: 'text', text: 'x'.repeat(50_000) }] }, 50_000],
		['JSON in a tool result', { text: JSON.stringify({ long: 'x'.repeat(30_000) }) }, 30_000],
	])('cuts a long text in %s and tells its full length', (_, content, fullLength) => {
		const text = toToolContent(content)!;

		expect(text.length).toBeLessThanOrEqual(MAX_TOOL_CONTENT_LENGTH);
		expect(text.length).toBeGreaterThan(MAX_TOOL_CONTENT_LENGTH - 200);
		expect(text).toContain(`… [cut, ${fullLength} characters in total]`);
	});

	it('keeps the short fields after long texts', () => {
		const long = 'x'.repeat(9_000);
		const text = toToolContent({ document: long, recipient_id: 7, notes: long, page: 2 })!;

		expect(text.length).toBeLessThanOrEqual(MAX_TOOL_CONTENT_LENGTH);
		expect(JSON.parse(text)).toMatchObject({ recipient_id: 7, page: 2 });
	});

	it('keeps the short fields after a long text in JSON inside a text', () => {
		const row = { document: 'x'.repeat(9_000), password: SECRET, page: 2 };
		const result = { content: [{ type: 'text', text: JSON.stringify([row]) }] };

		const text = toToolContent(result)!;

		expect(text.length).toBeLessThanOrEqual(MAX_TOOL_CONTENT_LENGTH);
		const [safeRow] = JSON.parse(JSON.parse(text).content[0].text);
		expect(safeRow).toMatchObject({ password: '[REDACTED]', page: 2 });
		expect(safeRow.document).toMatch(/^x{7000,}… \[cut, 9000 characters in total\]$/);
	});

	it('keeps the fields next to JSON inside a text that has too many fields', () => {
		const list = JSON.stringify(Array.from({ length: 5_000 }, () => 'abc'));

		const text = toToolContent({ list, page: 2 })!;

		expect(text.length).toBeLessThanOrEqual(MAX_TOOL_CONTENT_LENGTH);
		expect(text.length).toBeGreaterThan(MAX_TOOL_CONTENT_LENGTH - 200);
		expect(JSON.parse(text)).toEqual({
			list: expect.stringMatching(/… \[cut, 30001 characters in total\]$/),
			page: 2,
		});
	});

	it('cuts content with too many fields and tells its full length', () => {
		const content = Array.from({ length: 5_000 }, () => 'abc');

		const text = toToolContent(content)!;

		expect(text).toHaveLength(MAX_TOOL_CONTENT_LENGTH);
		expect(text).toMatch(/… \[cut, 30001 characters in total\]$/);
	});

	it('does not cut content of exactly the limit', () => {
		const text = 'x'.repeat(MAX_TOOL_CONTENT_LENGTH - 2);

		expect(toToolContent(text)).toBe(`"${text}"`);
	});

	it('removes a secret before it cuts, so that no part of the secret stays', () => {
		const text = toToolContent({ a: 'x'.repeat(7_900), password: SECRET.repeat(100) });

		expect(text).not.toContain(SECRET.slice(0, 5));
	});

	it('keeps the value next to a very long name', () => {
		const row = { name: 'A'.repeat(200_000), value: 'maya' };

		expect(JSON.parse(toToolContent(row)!)).toMatchObject({ value: 'maya' });
	});

	it('stops reading very large content, so that a call does not block n8n', () => {
		let reads = 0;
		const row = {
			get text() {
				reads++;
				return 'x'.repeat(1_000);
			},
		};

		const text = toToolContent({ rows: Array<typeof row>(10_000).fill(row) });

		expect(text).toHaveLength(MAX_TOOL_CONTENT_LENGTH);
		expect(reads).toBeLessThan(1_100);
	});

	it('leaves out content after the limit and keeps the short fields next to it', () => {
		const large = JSON.stringify('x'.repeat(999_000));

		const text = toToolContent({ large: [large, large], id: 7, late: { password: SECRET } })!;

		expect(JSON.parse(text)).toMatchObject({ id: 7, late: expect.stringContaining('[cut') });
		expect(text).not.toContain(SECRET);
	});

	it('leaves out JSON text that is longer than what the filter can still read', () => {
		const large = JSON.stringify('x'.repeat(990_000));
		const late = `{"pass\\u0077ord":"${SECRET}","x":"${'x'.repeat(3_000)}"}`;

		const text = toToolContent({ large, late, id: 7 })!;

		expect(JSON.parse(text)).toMatchObject({
			id: 7,
			late: `[REDACTED]… [cut, ${late.length} characters in total]`,
		});
		expect(text).not.toContain(SECRET);
	});

	it('gives nothing for content that is not JSON', () => {
		expect(toToolContent(undefined)).toBeUndefined();
		expect(toToolContent({ n: 1n })).toBeUndefined();
	});
});

function nest(value: unknown, levels: number): unknown {
	return levels === 0 ? value : { child: nest(value, levels - 1) };
}
