import { digest } from '../test-chat-memory';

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
});
