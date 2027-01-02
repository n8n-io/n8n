import { redactMatches } from '../mask';
import type { GuardrailResult } from '../types';

const result = (info: GuardrailResult['info']): GuardrailResult => ({
	guardrailName: 'test',
	tripwireTriggered: true,
	info,
});

describe('redactMatches', () => {
	it('returns the text unchanged when no check reported matches', () => {
		expect(redactMatches('hello', [])).toBe('hello');
		expect(redactMatches('hello', [result({})])).toBe('hello');
		expect(redactMatches('hello', [result({ maskEntities: {} })])).toBe('hello');
	});

	it('masks maskEntities with their type token', () => {
		const masked = redactMatches('Email john@example.com or call 555-1234 about SSN 111-22-3333', [
			result({
				maskEntities: {
					EMAIL_ADDRESS: ['john@example.com'],
					PHONE_NUMBER: ['555-1234'],
					US_SSN: ['111-22-3333'],
				},
			}),
		]);
		expect(masked).toBe('Email <EMAIL_ADDRESS> or call <PHONE_NUMBER> about SSN <US_SSN>');
	});

	it('merges matches from several results, longest match first', () => {
		const masked = redactMatches('Visit https://example.com/a and https://example.com/a/b', [
			result({ maskEntities: { URL: ['https://example.com/a/b', 'https://example.com/a'] } }),
			result({ maskEntities: { HOST: ['example.com'] } }),
		]);
		expect(masked).toBe('Visit <URL> and <URL>');
	});

	it('masks matchedKeywords with a KEYWORD token', () => {
		const masked = redactMatches('The secret plans are internal only', [
			result({ matchedKeywords: ['secret', 'internal'] }),
		]);
		expect(masked).toBe('The <KEYWORD> plans are <KEYWORD> only');
	});

	it('ignores non-string keyword entries', () => {
		const masked = redactMatches('unchanged', [result({ matchedKeywords: [42, null] })]);
		expect(masked).toBe('unchanged');
	});

	it('masks every casing of a matched keyword, not only the reported one', () => {
		const masked = redactMatches('The Secret plan and a secret key', [
			result({ matchedKeywords: ['Secret'] }),
		]);
		expect(masked).toBe('The <KEYWORD> plan and a <KEYWORD> key');
	});

	it('treats regex metacharacters literally', () => {
		const masked = redactMatches('Key a.b*c present', [
			result({ maskEntities: { SECRET: ['a.b*c'] } }),
		]);
		expect(masked).toBe('Key <SECRET> present');
	});

	it('lets the longer match win when matches overlap', () => {
		const masked = redactMatches('abcdef', [
			result({ maskEntities: { SHORT: ['abc'], LONG: ['bcdef'] } }),
		]);
		expect(masked).toBe('a<LONG>');
	});

	it('masks a match nested in a longer one only once', () => {
		const masked = redactMatches('xx example.com/a example.com yy', [
			result({ maskEntities: { URL: ['example.com/a'], HOST: ['example.com'] } }),
		]);
		expect(masked).toBe('xx <URL> <HOST> yy');
	});

	it('masks repeated and adjacent matches', () => {
		const masked = redactMatches('aaaa a.b a.ba.b', [
			result({ maskEntities: { A: ['aa'], B: ['a.b'] } }),
		]);
		expect(masked).toBe('<A><A> <B> <B><B>');
	});

	it('masks matches with characters outside the basic plane', () => {
		const masked = redactMatches('call 📞 now', [result({ maskEntities: { ICON: ['📞'] } })]);
		expect(masked).toBe('call <ICON> now');
	});

	describe('input size', () => {
		// Generous for slow CI machines; a pass per match over the text takes several times this
		const budgetMs = 2000;

		it('masks tens of thousands of distinct domains quickly', () => {
			const domains = Array.from({ length: 26_000 }, (_, i) => `d${i}.example.com`);
			const text = domains.join(' ');
			const start = performance.now();
			const masked = redactMatches(text, [result({ maskEntities: { URL: domains } })]);
			expect(performance.now() - start).toBeLessThan(budgetMs);
			expect(masked).toBe(Array(26_000).fill('<URL>').join(' '));
		});

		it('masks many nested matches quickly', () => {
			const nested = Array.from({ length: 2_000 }, (_, i) => 'a'.repeat(i + 1));
			const text = 'a'.repeat(200_000);
			const start = performance.now();
			const masked = redactMatches(text, [result({ maskEntities: { A: nested } })]);
			expect(performance.now() - start).toBeLessThan(budgetMs);
			// The longest match (2000 characters) is taken each time: 200000 / 2000 = 100 matches
			expect(masked).toBe('<A>'.repeat(100));
		});

		it('resolves heavily overlapping matches in linear time', () => {
			// Shape of the reported event-loop block: two entities whose matches overlap
			// across very long runs of the same character
			const n = 131_072;
			const run = 'a'.repeat(n);
			const text = run + 'c' + run + 'b' + 'x'.repeat(n) + 'a'.repeat(2 * n - 1) + 'b';
			const start = performance.now();
			const masked = redactMatches(text, [result({ maskEntities: { A: [run, run + 'b'] } })]);
			expect(performance.now() - start).toBeLessThan(budgetMs);
			expect(masked).toBe('<A>c' + '<A>' + 'x'.repeat(n) + 'a'.repeat(n - 1) + '<A>');
		});

		it('masks many domains that end with each other quickly', () => {
			const domains = Array.from({ length: 2_000 }, (_, i) => `${'a'.repeat(i + 1)}.co`);
			const text = domains.join(' ');
			const start = performance.now();
			const masked = redactMatches(text, [result({ maskEntities: { URL: domains } })]);
			expect(performance.now() - start).toBeLessThan(budgetMs);
			expect(masked).toBe(Array(2_000).fill('<URL>').join(' '));
		});

		it('masks tens of thousands of distinct personal data matches quickly', () => {
			const emails = Array.from({ length: 20_000 }, (_, i) => `user${i}@mail.example.org`);
			const phones = Array.from({ length: 20_000 }, (_, i) => `555-${String(i).padStart(5, '0')}`);
			const text = [...emails, ...phones].join(', ');
			const start = performance.now();
			const masked = redactMatches(text, [
				result({ maskEntities: { EMAIL_ADDRESS: emails, PHONE_NUMBER: phones } }),
			]);
			expect(performance.now() - start).toBeLessThan(budgetMs);
			expect(masked.startsWith('<EMAIL_ADDRESS>, <EMAIL_ADDRESS>')).toBe(true);
			expect(masked.endsWith('<PHONE_NUMBER>, <PHONE_NUMBER>')).toBe(true);
			expect(masked).not.toContain('@');
		});
	});

	it('masks a literal __proto__ keyword', () => {
		const masked = redactMatches('value __proto__ and secret', [
			result({ matchedKeywords: ['__proto__'] }),
		]);
		expect(masked).toBe('value <KEYWORD> and secret');
	});
});
