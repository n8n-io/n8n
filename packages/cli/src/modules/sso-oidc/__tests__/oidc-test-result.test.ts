import type { OidcLoginPath } from '../oidc-login-path';
import { renderOidcTestFailure, renderOidcTestSuccess } from '../views/oidc-test-result';

describe('renderOidcTestSuccess', () => {
	const claims = { sub: 'user-1', acr: 'urn:loa:1' };
	const userInfo = {
		email: 'jane.doe@example.com',
		given_name: 'Jane',
		family_name: 'Doe',
		sub: 'user-1',
		groups: ['admins', 'engineers'],
	};

	it('renders the email, names and subject from userInfo', () => {
		const html = renderOidcTestSuccess({ claims, userInfo }, 'nonce-value');

		expect(html).toContain('jane.doe@example.com');
		expect(html).toContain('Jane');
		expect(html).toContain('Doe');
		expect(html).toContain('user-1');
	});

	it('embeds the full claims and userInfo as JSON for debugging', () => {
		const html = renderOidcTestSuccess({ claims, userInfo }, 'nonce-value');

		// JSON is HTML-escaped, so quotes become &quot; inside <pre>
		expect(html).toContain('&quot;groups&quot;');
		expect(html).toContain('&quot;admins&quot;');
		expect(html).toContain('&quot;acr&quot;');
	});

	it.each<[string, OidcLoginPath | undefined]>([
		['without a login path', undefined],
		['with a login path', { path: 'settings-row', fallbackReason: 'no-holder' }],
	])('escapes HTML metacharacters in claim values %s', (_, loginPath) => {
		const html = renderOidcTestSuccess(
			{
				claims: { sub: 'user-1' },
				userInfo: { email: '<script>alert(1)</script>@example.com', sub: 'user-1' },
				loginPath,
			},
			'nonce-value',
		);

		expect(html).not.toContain('<script>alert(1)</script>');
		expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
	});

	describe('settings used for the test', () => {
		it('does not show the settings section without a login path', () => {
			const html = renderOidcTestSuccess({ claims, userInfo }, 'nonce-value');

			expect(html).not.toContain('Settings used for this test');
			expect(html).not.toContain('<strong>Source:</strong>');
			expect(html).not.toContain('Fallback reason');
			expect(html).toContain('</ul>\n\t<details>');
		});

		it('shows the trusted source and no fallback reason when the test used the source', () => {
			const html = renderOidcTestSuccess(
				{ claims, userInfo, loginPath: { path: 'trusted-source' } },
				'nonce-value',
			);

			expect(html).toContain('<h2>Settings used for this test:</h2>');
			expect(html).toContain('<li><strong>Source:</strong> Trusted source</li>');
			expect(html).not.toContain('Saved OIDC settings');
			expect(html).not.toContain('Fallback reason');
		});

		it.each<{ loginPath: OidcLoginPath; source: string; sentence: string }>([
			{
				loginPath: { path: 'settings-row', fallbackReason: 'source-unreadable' },
				source: 'Saved OIDC settings',
				sentence: "n8n couldn't read the trusted source.",
			},
			{
				loginPath: { path: 'settings-row', fallbackReason: 'no-holder' },
				source: 'Saved OIDC settings',
				sentence: "There isn't exactly one trusted source for OIDC login.",
			},
		])(
			'shows $source and the sentence for $loginPath.fallbackReason',
			({ loginPath, source, sentence }) => {
				const html = renderOidcTestSuccess({ claims, userInfo, loginPath }, 'nonce-value');

				expect(html).toContain(`<li><strong>Source:</strong> ${source}</li>`);
				expect(html).toContain(`<li><strong>Fallback reason:</strong> ${sentence}</li>`);
			},
		);
	});

	it('should close the window from a nonced script rather than an inline handler', () => {
		const html = renderOidcTestSuccess({ claims, userInfo }, 'nonce-value');

		expect(html).toContain('<script nonce="nonce-value">');
		expect(html).toContain("document.getElementById('close-window')");
		expect(html).not.toMatch(/\son[a-z]+=/i);
	});
});

describe('renderOidcTestFailure', () => {
	it('should escape the error message', () => {
		const html = renderOidcTestFailure(new Error('<img src=x onerror=alert(1)>'), 'nonce-value');

		expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
		expect(html).not.toContain('<img src=x');
	});

	it('should close the window from a nonced script rather than an inline handler', () => {
		const html = renderOidcTestFailure(new Error('nope'), 'nonce-value');

		expect(html).toContain('<script nonce="nonce-value">');
		expect(html).not.toMatch(/\son[a-z]+=/i);
	});
});
