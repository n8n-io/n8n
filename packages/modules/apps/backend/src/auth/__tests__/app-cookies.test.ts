import { embeddedAppCookieOptions } from '../app-cookies';

describe('embeddedAppCookieOptions', () => {
	const crossSite = {
		httpOnly: true,
		secure: true,
		sameSite: 'none',
		partitioned: true,
		path: '/',
	};

	it.each(['https://apps.example.com', 'http://apps.localhost:5678', 'http://localhost:5678'])(
		'allows the cookie in a frame on another site for %s',
		(url) => {
			expect(embeddedAppCookieOptions(new URL(url))).toEqual(crossSite);
		},
	);

	it('uses a same-site cookie for other http hosts', () => {
		expect(embeddedAppCookieOptions(new URL('http://apps.example.com'))).toEqual({
			httpOnly: true,
			secure: false,
			sameSite: 'lax',
			path: '/',
		});
	});
});
