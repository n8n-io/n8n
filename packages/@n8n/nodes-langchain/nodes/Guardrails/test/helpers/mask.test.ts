import { replaceEntities } from '../../helpers/mask';

const entities = (map: Record<string, string>): Record<string, string> =>
	Object.assign(Object.create(null) as Record<string, string>, map);

describe('replaceEntities', () => {
	it('returns the text unchanged when there is nothing to replace', () => {
		expect(replaceEntities('hello', {})).toBe('hello');
		expect(replaceEntities('hello', entities({ xyz: '<X>' }))).toBe('hello');
		expect(replaceEntities('hello', entities({ '': '<X>' }))).toBe('hello');
	});

	it('replaces matches with their tokens', () => {
		const masked = replaceEntities(
			'Email john@example.com or call 555-1234 about SSN 111-22-3333',
			entities({
				'john@example.com': '<EMAIL_ADDRESS>',
				'555-1234': '<PHONE_NUMBER>',
				'111-22-3333': '<US_SSN>',
			}),
		);
		expect(masked).toBe('Email <EMAIL_ADDRESS> or call <PHONE_NUMBER> about SSN <US_SSN>');
	});

	it('lets the longest match win', () => {
		const masked = replaceEntities(
			'Visit https://example.com/a and https://example.com/a/b',
			entities({
				'https://example.com/a': '<URL>',
				'https://example.com/a/b': '<URL>',
				'example.com': '<HOST>',
			}),
		);
		expect(masked).toBe('Visit <URL> and <URL>');
	});

	it('treats regex metacharacters literally', () => {
		expect(replaceEntities('Key a.b*c present', entities({ 'a.b*c': '<SECRET>' }))).toBe(
			'Key <SECRET> present',
		);
	});

	it('lets the longer match win when matches overlap', () => {
		expect(replaceEntities('abcdef', entities({ abc: '<SHORT>', bcdef: '<LONG>' }))).toBe(
			'a<LONG>',
		);
	});

	it('masks a match nested in a longer one only once', () => {
		const masked = replaceEntities(
			'xx example.com/a example.com yy',
			entities({ 'example.com/a': '<URL>', 'example.com': '<HOST>' }),
		);
		expect(masked).toBe('xx <URL> <HOST> yy');
	});

	it('masks repeated and adjacent matches', () => {
		const masked = replaceEntities('aaaa a.b a.ba.b', entities({ aa: '<A>', 'a.b': '<B>' }));
		expect(masked).toBe('<A><A> <B> <B><B>');
	});

	it('does not replace inside an earlier replacement token', () => {
		expect(replaceEntities('foo bar', entities({ foo: '<bar>', bar: '<B>' }))).toBe('<bar> <B>');
	});

	it('masks matches with characters outside the basic plane', () => {
		expect(replaceEntities('call 📞 now', entities({ '📞': '<ICON>' }))).toBe('call <ICON> now');
	});

	it('masks a literal __proto__ entity', () => {
		expect(replaceEntities('value __proto__ end', entities({ ['__proto__']: '<P>' }))).toBe(
			'value <P> end',
		);
	});

	describe('input size', () => {
		// Generous for slow CI machines; a pass per match over the text takes several times this
		const budgetMs = 2000;

		it('masks tens of thousands of distinct domains quickly', () => {
			const domains = Array.from({ length: 26_000 }, (_, i) => `d${i}.example.com`);
			const map = entities(Object.fromEntries(domains.map((d) => [d, '<URL>'])));
			const start = performance.now();
			const masked = replaceEntities(domains.join(' '), map);
			expect(performance.now() - start).toBeLessThan(budgetMs);
			expect(masked).toBe(Array(26_000).fill('<URL>').join(' '));
		});

		it('masks many nested matches quickly', () => {
			const nested = Array.from({ length: 2_000 }, (_, i) => 'a'.repeat(i + 1));
			const map = entities(Object.fromEntries(nested.map((n) => [n, '<A>'])));
			const start = performance.now();
			const masked = replaceEntities('a'.repeat(200_000), map);
			expect(performance.now() - start).toBeLessThan(budgetMs);
			expect(masked).toBe('<A>'.repeat(100));
		});

		it('masks many domains that end with each other quickly', () => {
			const domains = Array.from({ length: 2_000 }, (_, i) => `${'a'.repeat(i + 1)}.co`);
			const map = entities(Object.fromEntries(domains.map((d) => [d, '<URL>'])));
			const start = performance.now();
			const masked = replaceEntities(domains.join(' '), map);
			expect(performance.now() - start).toBeLessThan(budgetMs);
			expect(masked).toBe(Array(2_000).fill('<URL>').join(' '));
		});
	});
});
