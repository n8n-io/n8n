import { type CallMemory, digest, rememberCall } from '../test-chat-memory';

describe('digest', () => {
	it.each(['', ' '.repeat(600)])('keeps each digit of a large integer (%j)', (filler) => {
		const text = `{"filler":"${filler}","id":9007199254740993,"chat":{"id":-1009007199254740993}}`;

		expect(digest(text)).toContain('9007199254740993');
		expect(digest(text)).toContain('-1009007199254740993');
	});

	it('hides a secret that looks like a JSON value, also in a long value', () => {
		const reply = { filler: ' '.repeat(600), note: 'password: hunter22', id: 'page-1' };

		expect(digest(reply)).toContain('page-1');
		expect(digest(reply)).not.toContain('hunter22');
	});

	it('stays short for a wide, a deep and a long-named value', () => {
		const wide = Array.from({ length: 5_000 }, (_, index) => ({ id: `item-${index}` }));
		let deep: object = { id: 'deep' };
		for (let i = 0; i < 1_500; i++) deep = { child: deep };
		const longName = { ['k'.repeat(1_000_000)]: wide };

		for (const value of [wide, deep, longName, JSON.stringify(wide), 'eyJ-'.repeat(1_000_000)]) {
			expect(digest({ id: 'page-1', value })).toContain('page-1');
			expect(digest(value).length).toBeLessThanOrEqual(600);
		}
	});

	it('hides a secret at the end of a short copy', () => {
		const token = `eyJ${'a'.repeat(500)}.${'b'.repeat(500)}.${'c'.repeat(100)}`;

		expect(digest(`${'x '.repeat(290)}${token}`)).not.toContain('eyJ');
	});

	it('hides a secret that has the form of an issue key, and shows an issue key', () => {
		const text = digest({
			password: 'HUNTER-22',
			api_key: 'PROD-1234',
			sessionKey: 'ABC-9',
			key: 'OPS-12',
			issueKey: 'OPS-13',
		});

		for (const secret of ['HUNTER-22', 'PROD-1234', 'ABC-9']) expect(text).not.toContain(secret);
		expect(text).toContain('OPS-12');
		expect(text).toContain('OPS-13');
	});
});

describe('rememberCall', () => {
	const append = 'POST /rows reply: {"ok":true} body: {"row":"A"}';
	const remember = (calls: string[]) => {
		const memory: CallMemory = new Map();
		for (const call of calls) rememberCall(memory, 'sheets.example', call);
		return memory.get('sheets.example') ?? [];
	};

	it('counts each identical call', () => {
		expect(remember([append, append])).toEqual([`[2 times] ${append}`]);
		expect(remember([append, append, append])).toEqual([`[3 times] ${append}`]);
	});

	it('keeps the order of identical calls with another call between them', () => {
		const other = 'POST /rows reply: {"ok":true} body: {"row":"B"}';

		expect(remember([append, other, append, append])).toEqual([
			append,
			other,
			`[2 times] ${append}`,
		]);
	});

	it('keeps a write when the same read follows it many times', () => {
		const read = `get_page({"page":1}) -> ${'text '.repeat(60)}`;

		expect(remember([append, ...Array.from({ length: 100 }, () => read)])).toEqual([
			append,
			`[100 times] ${read}`,
		]);
	});

	it('never moves a call past a later one when the memory is full', () => {
		const clear = 'POST /clear reply: {"ok":true}';
		const others = Array.from({ length: 11 }, (_, i) => `POST /note-${i} ${'x'.repeat(522)}`);
		const lines = remember([append, clear, append, ...others]);

		// The oldest line goes. Two rows after the clear would be wrong.
		expect(lines.slice(0, 2)).toEqual([clear, append]);
		expect(lines.join('\n').length).toBeLessThanOrEqual(6_000);
	});
});
