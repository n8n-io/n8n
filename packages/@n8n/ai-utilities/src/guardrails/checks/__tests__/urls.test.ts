import { redactMatches } from '../../mask';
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

		it.each([
			['Check out https://example.com.', 'https://example.com'],
			['Visit https://example.com, then sign in.', 'https://example.com'],
			['Compare https://example.com; or https://example.com:', 'https://example.com'],
			['Works! https://example.com! Really? https://example.com?', 'https://example.com'],
			['Read [the docs](https://example.com) now.', 'https://example.com'],
			['Server at https://example.com:8080.', 'https://example.com:8080'],
		])('strips trailing punctuation from scheme URLs in "%s"', (input, expected) => {
			const result = urls(input, config);
			expect(result.tripwireTriggered).toBe(false);
			expect(result.info.detected).toEqual([expected]);
		});

		it.each([
			['(example.com/path).', 'example.com/path'],
			['[example.com/path]', 'example.com/path'],
			['(1.2.3.4:8080/x).', '1.2.3.4:8080/x'],
		])('strips trailing punctuation from scheme-less and IP paths in "%s"', (input, expected) => {
			expect(detect(input)).toEqual([expected]);
		});

		it.each([
			[
				'See https://en.wikipedia.org/wiki/Rust_(programming_language) for info',
				'https://en.wikipedia.org/wiki/Rust_(programming_language)',
			],
			[
				'[Rust](https://en.wikipedia.org/wiki/Rust_(programming_language))',
				'https://en.wikipedia.org/wiki/Rust_(programming_language)',
			],
			['Run javascript:alert(1) now', 'javascript:alert(1)'],
			['Avoid (javascript:alert(1)).', 'javascript:alert(1)'],
			['Edge https://example.com/a)(b).', 'https://example.com/a)(b)'],
			[
				'Check https://example.com:8080/a.b,c?x=1&y=2#frag now',
				'https://example.com:8080/a.b,c?x=1&y=2#frag',
			],
		])('preserves balanced parentheses and internal punctuation in "%s"', (input, expected) => {
			expect(detect(input)).toEqual([expected]);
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

		it('allows a path-scoped URL with balanced parentheses inside punctuation', () => {
			const pathConfig = { ...config, allowedUrls: ['https://example.com/wiki/foo_(bar)'] };
			const result = urls('See (https://example.com/wiki/foo_(bar)).', pathConfig);
			expect(result.tripwireTriggered).toBe(false);
			expect(result.info.detected).toEqual(['https://example.com/wiki/foo_(bar)']);
		});

		it.each([
			['Click javascript:;', 'javascript:', 'javascript:: Blocked scheme: javascript'],
			['Payload: data:,', 'data:', 'data:: Blocked scheme: data'],
		])('preserves single-colon scheme prefixes in "%s"', (input, detected, reason) => {
			const result = urls(input, { ...config, allowedUrls: ['data'] });
			expect(result.tripwireTriggered).toBe(true);
			expect(result.info.detected).toEqual([detected]);
			expect(result.info.blockedReasons).toEqual([reason]);
		});

		it.each([
			['Unlisted https://other.org.', 'Unlisted <URL>.'],
			['[evil](https://other.org)', '[evil](<URL>)'],
			['Run javascript:alert(1) now', 'Run <URL> now'],
			['Use javascript in your app, not javascript:;', 'Use javascript in your app, not <URL>;'],
			['Store data safely (avoid data:)', 'Store data safely (avoid <URL>)'],
		])('preserves surrounding punctuation when redacting "%s"', (input, expected) => {
			expect(redactMatches(input, [urls(input, config)])).toBe(expected);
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
			['a scheme URL followed by many trailing dots', 'https://a.com/' + '.'.repeat(100_000)],
			['a scheme URL followed by many closing parens', 'https://a.com/' + ')'.repeat(100_000)],
		])('processes %s quickly', (_name, input) => {
			const start = performance.now();
			urls(input, config);
			expect(performance.now() - start).toBeLessThan(budgetMs);
		});
	});
});
