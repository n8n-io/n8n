import { isValidEmail } from '../is-valid-email';

describe('isValidEmail', () => {
	it.each([
		'user@example.com',
		'first.last+tag@sub.example.co.uk',
		"o'brien@example.com",
		'USER@EXAMPLE.COM',
		'user_name@example.museum',
	])('accepts %s', (email) => {
		expect(isValidEmail(email)).toBe(true);
	});

	it.each([
		'',
		'user',
		'user@',
		'@example.com',
		'user@example',
		'user..name@example.com',
		'user @example.com',
	])('rejects %j', (email) => {
		expect(isValidEmail(email)).toBe(false);
	});
});
