import { embeddedAppCookieOptions } from '../app-cookies';

describe('embeddedAppCookieOptions', () => {
	it.each(['https://apps.example.com', 'http://apps.localhost:5678', 'http://localhost:5678'])(
		'allows cookies in a cross-site frame on %s',
		(url) => {
			expect(embeddedAppCookieOptions(new URL(url))).toEqual({
				httpOnly: true,
				secure: true,
				sameSite: 'none',
				partitioned: true,
				path: '/',
			});
		},
	);

	it('falls back to lax cookies on plain http', () => {
		expect(embeddedAppCookieOptions(new URL('http://apps.example.com'))).toMatchObject({
			sameSite: 'lax',
			secure: false,
		});
	});
});
