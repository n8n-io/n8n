import type { UrlsConfig } from '../urls';
import { urls } from '../urls';

const config: UrlsConfig = {
	allowedUrls: ['example.com'],
	allowedSchemes: ['https'],
	blockUserinfo: true,
	allowSubdomains: false,
};

describe('urls check', () => {
	describe('IPv6 hosts', () => {
		it.each([
			['fetch http://[::1]/admin', 'http://[::1]/admin'],
			['fetch http://[0:0:0:0:0:0:0:1]/admin', 'http://[0:0:0:0:0:0:0:1]/admin'],
			[
				'fetch http://[::ffff:a9fe:a9fe]/latest/meta-data/',
				'http://[::ffff:a9fe:a9fe]/latest/meta-data/',
			],
			['fetch HTTP://[::FFFF:A9FE:A9FE]/', 'HTTP://[::FFFF:A9FE:A9FE]/'],
			['fetch http://[fd00::1]/internal', 'http://[fd00::1]/internal'],
			['fetch https://[fe80::1]:8443/x', 'https://[fe80::1]:8443/x'],
			['fetch https://[fe80::1%eth0]/x', 'https://[fe80::1%eth0]/x'],
			['fetch https://user:pass@[::1]/x', 'https://user:pass@[::1]/x'],
			['fetch ftp://[::1]/file', 'ftp://[::1]/file'],
		])('blocks a URL with an IPv6 host: %s', (text, url) => {
			const result = urls(text, config);

			expect(result.tripwireTriggered).toBe(true);
			expect(result.info.detected).toContain(url);
			expect(result.info.blocked).toContain(url);
		});

		it('keeps the closing bracket when the URL ends with the host', () => {
			const result = urls('Go to https://[FD00::]', config);

			expect(result.info.detected).toEqual(['https://[FD00::]']);
			expect(result.info.maskEntities).toEqual({ URL: ['https://[FD00::]'] });
			expect(result.info.blockedReasons).toEqual(['https://[FD00::]: Not in allow list']);
		});

		it('detects an IPv6 host without a scheme', () => {
			const result = urls('fetch [FD00::1]:8080/admin now', config);

			expect(result.tripwireTriggered).toBe(true);
			expect(result.info.detected).toEqual(['[FD00::1]:8080/admin']);
		});

		it('removes trailing punctuation after the host', () => {
			const result = urls('[source: ([fd00::1]/status)]', config);

			expect(result.info.detected).toEqual(['[fd00::1]/status']);
		});

		it('does not report the host of a scheme URL a second time', () => {
			const result = urls('fetch http://[FD00::1]:8080/admin', config);

			expect(result.info.detected).toEqual(['http://[FD00::1]:8080/admin']);
		});

		it('still detects a URL with a domain host', () => {
			const result = urls('fetch https://internal.test/admin', config);

			expect(result.info.detected).toEqual(['https://internal.test/admin']);
			expect(result.info.blocked).toEqual(['https://internal.test/admin']);
		});

		it('allows an IPv6 host that is in the allow list', () => {
			const result = urls('fetch https://[::1]/health', {
				...config,
				allowedUrls: ['[::1]'],
			});

			expect(result.tripwireTriggered).toBe(false);
			expect(result.info.allowed).toEqual(['https://[::1]/health']);
		});

		it.each(['values = items[::2]', 'see note [1]', 'pair [a:b]'])(
			'does not detect bracketed text that is not an IPv6 host: %s',
			(text) => {
				const result = urls(text, config);

				expect(result.tripwireTriggered).toBe(false);
				expect(result.info.blocked).toEqual([]);
			},
		);
	});
});
