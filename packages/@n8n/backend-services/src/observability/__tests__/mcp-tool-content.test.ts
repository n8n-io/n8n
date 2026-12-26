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
		['a nested field', { a: [{ b: { api_key: SECRET } }] }],
		['a field that holds an object', { credentials: { user: SECRET } }],
		['a field that holds a list', { secret: [SECRET] }],
		['JSON in a text', { content: [{ type: 'text', text: JSON.stringify([{ token: SECRET }]) }] }],
		['JSON in JSON in a text', JSON.stringify({ body: JSON.stringify({ passphrase: SECRET }) })],
		['cut JSON', `{"user": {"password": "${SECRET}", "name": "ma`],
		['cut JSON that ends in the secret', `{"user": {"password": "${SECRET}`],
		['cut JSON with a secret object', `{"credentials": {"user": "${SECRET}"}, "name": "ma`],
		['JSON inside other text', `Failed for {"accessToken": "a\\"${SECRET}"}`],
		[
			'JSON text that is too long to parse',
			`{"password":"${SECRET}","x":"${'x'.repeat(1_000_000)}"}`,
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
		['content that is too deep to check', nest({ note: SECRET }, 30)],
	])('removes the secret from %s', (_, content) => {
		const text = toToolContent(content);

		expect(text).toContain('[REDACTED]');
		expect(text).not.toContain(SECRET);
	});

	it('keeps the fields next to a removed secret in cut JSON', () => {
		expect(toToolContent('{"password": "x", "owner": "maya", "a')).toContain('maya');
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

	it('cuts long content at the limit and tells the full length', () => {
		const text = toToolContent({ long: 'x'.repeat(20_000) })!;

		expect(text).toHaveLength(MAX_TOOL_CONTENT_LENGTH);
		expect(text).toMatch(/… \[cut, \d+ characters in total\]$/);
	});

	it('removes a secret before it cuts, so that no part of the secret stays', () => {
		const text = toToolContent({ a: 'x'.repeat(7_900), password: SECRET.repeat(100) });

		expect(text).not.toContain(SECRET.slice(0, 5));
	});

	it('gives nothing for content that is not JSON', () => {
		expect(toToolContent(undefined)).toBeUndefined();
		expect(toToolContent({ n: 1n })).toBeUndefined();
	});
});

function nest(value: unknown, levels: number): unknown {
	return levels === 0 ? value : { child: nest(value, levels - 1) };
}
