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
		['a secret chosen by the user', { name: 'CI', secret: 'mine' }],
	])('refuses %s', (_, body) => {
		const result = CreateServiceAccountCredentialDto.safeParse(body);
		// A chosen secret is not refused by the schema, but it is dropped: n8n creates the secret.
		if ('secret' in body) {
			expect(result.success && 'secret' in result.data).toBe(false);
			return;
		}
		expect(result.success).toBe(false);
	});
});
