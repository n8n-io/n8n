import { CreateServiceAccountCredentialDto } from '../create-service-account-credential.dto';

describe('CreateServiceAccountCredentialDto', () => {
	test('accepts a name, defaults the type and trims the name', () => {
		const result = CreateServiceAccountCredentialDto.safeParse({ name: ' GitHub Actions ' });

		expect(result.success).toBe(true);
		expect(result.data).toEqual({ name: 'GitHub Actions', type: 'client_secret' });
	});

	test('accepts an expiry as an ISO date-time', () => {
		const result = CreateServiceAccountCredentialDto.safeParse({
			name: 'CI',
			expiresAt: '2027-06-01T00:00:00.000Z',
		});

		expect(result.success).toBe(true);
	});

	test.each([
		['a blank name', { name: '  ' }],
		['a name longer than 128 characters', { name: 'a'.repeat(129) }],
		['another type', { name: 'CI', type: 'private_key_jwt' }],
		['an expiry that is not a date-time', { name: 'CI', expiresAt: 'tomorrow' }],
		[
			'an expiry with an offset out of range',
			{ name: 'CI', expiresAt: '2027-06-01T00:00:00+99:99' },
		],
	])('refuses %s', (_, body) => {
		expect(CreateServiceAccountCredentialDto.safeParse(body).success).toBe(false);
	});

	test('drops a secret chosen by the user, because n8n creates the secret', () => {
		const result = CreateServiceAccountCredentialDto.safeParse({ name: 'CI', secret: 'mine' });

		expect(result.success).toBe(true);
		expect(result.data).not.toHaveProperty('secret');
	});
});
