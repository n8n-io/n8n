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

		it('strips trailing sentence punctuation from detected URLs', () => {
			expect(detect('Check out https://example.com.')).toEqual(['https://example.com']);
			expect(detect('Read [the docs](https://example.com) now.')).toEqual(['https://example.com']);
			expect(detect('(example.com/path).')).toEqual(['example.com/path']);
			expect(detect('(1.2.3.4:8080/x).')).toEqual(['1.2.3.4:8080/x']);
		});

		it('keeps parentheses that are balanced inside a URL', () => {
			expect(detect('See https://en.wikipedia.org/wiki/Rust_(programming_language) ok')).toEqual([
				'https://en.wikipedia.org/wiki/Rust_(programming_language)',
			]);
			expect(detect('Run javascript:alert(1) now')).toEqual(['javascript:alert(1)']);
		});

		it('keeps the colon of a single-colon scheme followed only by punctuation', () => {
			expect(detect('Bad javascript:; end')).toEqual(['javascript:']);
			expect(detect('Bad data:, end')).toEqual(['data:']);
		});

		it('does not detect a scheme embedded inside a word', () => {
			expect(detect('notjavascript:alert(1)')).toEqual([]);
			expect(detect('metadata:x')).toEqual([]);
		});

		it('detects ports on domains without a scheme', () => {
			expect(detect('open example.com:8080/api now')).toEqual(['example.com:8080/api']);
			expect(detect('open example.com:8080 now')).toEqual(['example.com:8080']);
		});

		it('detects an IPv6 host in a URL with a scheme', () => {
			expect(detect('ping http://[::1]:8080/health')).toEqual(['http://[::1]:8080/health']);
		});

		it('detects an IPv6 host that ends the detected text', () => {
			expect(detect('ping http://[::1] now')).toEqual(['http://[::1]']);
			expect(detect('ping http://[::1].')).toEqual(['http://[::1]']);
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

		it('does not trigger for a listed domain at the end of a sentence', async () => {
			expect((await checkFn('Check out https://example.com.')).tripwireTriggered).toBe(false);
		});

		it('allows a listed domain with a port', async () => {
			expect((await checkFn('go to example.com:8080')).tripwireTriggered).toBe(false);
		});

		it('allows an allow-listed IPv6 host', async () => {
			const fn = createUrlsCheckFn({ ...config, allowedUrls: ['[::1]'] });
			expect((await fn('ping http://[::1]:8080/health')).tripwireTriggered).toBe(false);
			expect((await fn('ping http://[::1]')).tripwireTriggered).toBe(false);
			expect((await fn('ping http://[::1]/x')).tripwireTriggered).toBe(false);
		});

		it('blocks and redacts an unlisted IPv6 host completely', () => {
			const text = 'ping http://[::1] now';
			expect(redactMatches(text, [urls(text, config)])).toBe('ping <URL> now');
		});

		it('blocks schemes that are not allowed', async () => {
			expect((await checkFn('ftp://example.com')).tripwireTriggered).toBe(true);
		});

		it('blocks a scheme wrapped in markdown emphasis', async () => {
			expect((await checkFn('_ftp://example.com/x_')).tripwireTriggered).toBe(true);
		});
	});

	it('redacts a blocked URL without swallowing surrounding punctuation', () => {
		const text = 'Unlisted https://other.org.';
		expect(redactMatches(text, [urls(text, config)])).toBe('Unlisted <URL>.');
		const markdown = '[evil](https://other.org)';
		expect(redactMatches(markdown, [urls(markdown, config)])).toBe('[evil](<URL>)');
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
