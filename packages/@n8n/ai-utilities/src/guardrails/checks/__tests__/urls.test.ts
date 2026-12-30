import { createUrlsCheckFn, urls } from '../urls';

const config = {
	allowedUrls: ['example.com'],
	allowedSchemes: ['http', 'https'],
	blockUserinfo: true,
	allowSubdomains: false,
};

const detect = (text: string) => urls(text, config).info.detected as string[];

describe('urlsCheck', () => {
	describe('detection', () => {
		it('detects domains without a scheme', () => {
			expect(detect('visit example.com now')).toEqual(['example.com']);
			expect(detect('foo-bar.io, baz.dev')).toEqual(['foo-bar.io', 'baz.dev']);
		});

		it('detects www, subdomains and paths', () => {
			expect(detect('see www.example.com/path?x=1 now')).toEqual(['www.example.com/path?x=1']);
			expect(detect('a.b.c.example.co.uk/x')).toEqual(['a.b.c.example.co.uk/x']);
		});

		it('detects URLs with a scheme once, without a duplicate domain entry', () => {
			expect(detect('https://x.com/a and y.org')).toEqual(['https://x.com/a', 'y.org']);
		});

		it('ignores punctuation around URLs', () => {
			expect(detect('(see example.com).')).toEqual(['example.com']);
			expect(detect('go to https://example.com/a then stop.')).toEqual(['https://example.com/a']);
			expect(detect('Check out https://example.com.')).toEqual(['https://example.com']);
			expect(detect('Read [the docs](https://example.com) now.')).toEqual(['https://example.com']);
			expect(detect('(example.com/path).')).toEqual(['example.com/path']);
			expect(detect('[example.com/path]')).toEqual(['example.com/path']);
			expect(detect('(1.2.3.4:8080/x).')).toEqual(['1.2.3.4:8080/x']);
		});

		it('preserves balanced parentheses and single-colon scheme prefixes', () => {
			expect(detect('https://en.wikipedia.org/wiki/Rust_(programming_language)')).toEqual([
				'https://en.wikipedia.org/wiki/Rust_(programming_language)',
			]);
			expect(detect('[wiki](https://en.wikipedia.org/wiki/Rust_(programming_language))')).toEqual([
				'https://en.wikipedia.org/wiki/Rust_(programming_language)',
			]);
			expect(detect('javascript:alert(1)')).toEqual(['javascript:alert(1)']);
			expect(detect('javascript:;')).toEqual(['javascript:']);
			expect(detect('data:,')).toEqual(['data:']);
		});

		it('detects the domain part of an email address', () => {
			expect(detect('mail me@example.com')).toEqual(['example.com']);
		});

		it('detects IP addresses', () => {
			expect(detect('host 1.2.3.4:8080/x')).toEqual(['1.2.3.4:8080/x']);
		});

		it('detects domains that follow a dot or a hyphen', () => {
			expect(detect('Open -evil.com')).toEqual(['evil.com']);
			expect(detect('.evil.com')).toEqual(['evil.com']);
			expect(detect('..evil.com/path')).toEqual(['evil.com/path']);
		});

		it('detects a domain after an underscore-separated label', () => {
			expect(detect('a_b.c.com')).toEqual(['c.com']);
		});

		it('does not detect plain words or a name that starts after an underscore', () => {
			expect(detect('hello world')).toEqual([]);
			expect(detect('x_y.com')).toEqual([]);
		});
	});

	describe('allow list', () => {
		const checkFn = createUrlsCheckFn(config);

		it('allows listed domains', async () => {
			expect((await checkFn('go to example.com')).tripwireTriggered).toBe(false);
		});

		it('blocks unlisted domains', async () => {
			expect((await checkFn('go to other.org')).tripwireTriggered).toBe(true);
		});

		it('blocks schemes that are not allowed', async () => {
			expect((await checkFn('ftp://example.com')).tripwireTriggered).toBe(true);
		});
	});

	describe('input size', () => {
		// Generous for slow CI machines; quadratic behaviour takes many seconds at these sizes
		const budgetMs = 1000;

		it.each([
			['repeated "a."', 'a.'.repeat(100_000)],
			['repeated "a-"', 'a-'.repeat(100_000)],
			['repeated "-a."', '-a.'.repeat(100_000)],
			['repeated ".a"', '.a'.repeat(100_000)],
			['repeated "a.com/" separated by spaces', 'a.com/ '.repeat(50_000)],
			['repeated "a/" ', 'a/'.repeat(100_000)],
			['repeated "a_a."', 'a_a.'.repeat(100_000)],
			['a large run of repeated "a_a."', 'a_a.'.repeat(250_000)],
			['repeated "a.a" separated by spaces', 'a.a '.repeat(100_000)],
			['a domain followed by many dots', 'a.com' + '.'.repeat(100_000)],
			['a path followed by many dots and a character', 'a.com/' + '.'.repeat(100_000) + 'x'],
			['a scheme URL followed by many dots', 'https://a.com/' + '.'.repeat(100_000) + 'x'],
		])('processes %s quickly', (_name, input) => {
			const start = performance.now();
			urls(input, config);
			expect(performance.now() - start).toBeLessThan(budgetMs);
		});
	});
});
