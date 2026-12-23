import { replaceEntities } from '../../helpers/mask';
import { applyPreflightModifications } from '../../helpers/preflight';

describe('replaceEntities', () => {
	it('returns the text unchanged when there is nothing to replace', () => {
		expect(replaceEntities('hello', {})).toBe('hello');
		expect(replaceEntities('hello', { '': '<EMPTY>' })).toBe('hello');
		expect(replaceEntities('hello', { world: '<W>' })).toBe('hello');
	});

	it('replaces entities with their tokens', () => {
		const masked = replaceEntities(
			'Email john@example.com or call 555-1234 about SSN 111-22-3333',
			{
				'john@example.com': '<EMAIL_ADDRESS>',
				'555-1234': '<PHONE_NUMBER>',
				'111-22-3333': '<US_SSN>',
			},
		);
		expect(masked).toBe('Email <EMAIL_ADDRESS> or call <PHONE_NUMBER> about SSN <US_SSN>');
	});

	it('treats regex metacharacters literally', () => {
		expect(replaceEntities('Key a.b*c present, axbbc not', { 'a.b*c': '<SECRET>' })).toBe(
			'Key <SECRET> present, axbbc not',
		);
	});

	it('lets the longer match win when matches overlap', () => {
		expect(replaceEntities('abcdef', { abc: '<SHORT>', bcdef: '<LONG>' })).toBe('a<LONG>');
	});

	it('masks a match nested in a longer one only once', () => {
		const masked = replaceEntities('xx example.com/a example.com yy', {
			'example.com/a': '<URL>',
			'example.com': '<HOST>',
		});
		expect(masked).toBe('xx <URL> <HOST> yy');
	});

	it('merges longer and shorter matches of the same text', () => {
		const masked = replaceEntities('Visit https://example.com/a and https://example.com/a/b', {
			'https://example.com/a/b': '<URL>',
			'https://example.com/a': '<URL>',
			'example.com': '<HOST>',
		});
		expect(masked).toBe('Visit <URL> and <URL>');
	});

	it('masks repeated and adjacent matches', () => {
		expect(replaceEntities('aaaa a.b a.ba.b', { aa: '<A>', 'a.b': '<B>' })).toBe(
			'<A><A> <B> <B><B>',
		);
	});

	it('masks matches with characters outside the basic plane', () => {
		expect(replaceEntities('call 📞 now', { '📞': '<ICON>' })).toBe('call <ICON> now');
	});

	it('does not replace inside a token that was just inserted', () => {
		expect(replaceEntities('a b', { a: '<b>', b: '<X>' })).toBe('<b> <X>');
	});

	describe('input size', () => {
		// Generous for slow CI machines; a pass per match over the text takes several times this
		const budgetMs = 2000;

		it('masks tens of thousands of distinct domains quickly', () => {
			const domains = Array.from({ length: 26_000 }, (_, i) => `d${i}.example.com`);
			const entities = Object.fromEntries(domains.map((d) => [d, '<URL>']));
			const start = performance.now();
			const masked = replaceEntities(domains.join(' '), entities);
			expect(performance.now() - start).toBeLessThan(budgetMs);
			expect(masked).toBe(Array(26_000).fill('<URL>').join(' '));
		});

		it('masks many nested matches quickly', () => {
			const entities = Object.fromEntries(
				Array.from({ length: 2_000 }, (_, i) => ['a'.repeat(i + 1), '<A>']),
			);
			const start = performance.now();
			const masked = replaceEntities('a'.repeat(200_000), entities);
			expect(performance.now() - start).toBeLessThan(budgetMs);
			// The longest match (2000 characters) is taken each time: 200000 / 2000 = 100 matches
			expect(masked).toBe('<A>'.repeat(100));
		});

		it('masks many domains that end with each other quickly', () => {
			const domains = Array.from({ length: 2_000 }, (_, i) => `${'a'.repeat(i + 1)}.co`);
			const entities = Object.fromEntries(domains.map((d) => [d, '<URL>']));
			const start = performance.now();
			const masked = replaceEntities(domains.join(' '), entities);
			expect(performance.now() - start).toBeLessThan(budgetMs);
			expect(masked).toBe(Array(2_000).fill('<URL>').join(' '));
		});

		it('masks tens of thousands of distinct personal data matches quickly', () => {
			const emails = Array.from({ length: 20_000 }, (_, i) => `user${i}@mail.example.org`);
			const phones = Array.from({ length: 20_000 }, (_, i) => `555-${String(i).padStart(5, '0')}`);
			const entities = {
				...Object.fromEntries(emails.map((e) => [e, '<EMAIL_ADDRESS>'])),
				...Object.fromEntries(phones.map((p) => [p, '<PHONE_NUMBER>'])),
			};
			const start = performance.now();
			const masked = replaceEntities([...emails, ...phones].join(', '), entities);
			expect(performance.now() - start).toBeLessThan(budgetMs);
			expect(masked.startsWith('<EMAIL_ADDRESS>, <EMAIL_ADDRESS>')).toBe(true);
			expect(masked.endsWith('<PHONE_NUMBER>, <PHONE_NUMBER>')).toBe(true);
			expect(masked).not.toContain('@');
		});
	});
});

describe('applyPreflightModifications masking', () => {
	it('masks a literal __proto__ match', () => {
		const masked = applyPreflightModifications('value __proto__ and secret', [
			{
				guardrailName: 'test',
				tripwireTriggered: true,
				info: { maskEntities: { KEYWORD: ['__proto__'] } },
			},
		]);
		expect(masked).toBe('value <KEYWORD> and secret');
	});

	it('merges matches from several results, longest match first', () => {
		const masked = applyPreflightModifications(
			'Visit https://example.com/a and https://example.com/a/b',
			[
				{
					guardrailName: 'urls',
					tripwireTriggered: true,
					info: { maskEntities: { URL: ['https://example.com/a/b', 'https://example.com/a'] } },
				},
				{
					guardrailName: 'other',
					tripwireTriggered: true,
					info: { maskEntities: { HOST: ['example.com'] } },
				},
			],
		);
		expect(masked).toBe('Visit <URL> and <URL>');
	});
});
