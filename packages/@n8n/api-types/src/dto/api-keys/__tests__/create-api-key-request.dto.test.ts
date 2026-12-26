import { CreateApiKeyRequestDto } from '../create-api-key-request.dto';

describe('CreateApiKeyRequestDto', () => {
	describe('Valid requests', () => {
		test.each([
			{
				name: 'expiresAt in the future',
				expiresAt: Math.floor(Date.now() / 1000) + 1000,
				scopes: ['user:create'],
			},
			{
				name: 'expiresAt null',
				expiresAt: null,
				scopes: ['user:create'],
			},
		])('should succeed validation for $name', ({ expiresAt, scopes }) => {
			const result = CreateApiKeyRequestDto.safeParse({ label: 'valid', expiresAt, scopes });

			expect(result.success).toBe(true);
		});
	});

	describe('Invalid requests', () => {
		test.each([
			{
				name: 'expiresAt in the past',
				expiresAt: Math.floor(Date.now() / 1000) - 1000,
				scopes: ['user:create'],
				expectedErrorPath: ['expiresAt'],
			},
			{
				name: 'expiresAt set to 0 (Unix epoch)',
				expiresAt: 0,
				scopes: ['user:create'],
				expectedErrorPath: ['expiresAt'],
			},
			{
				name: 'expiresAt with a decimal value',
				expiresAt: Math.floor(Date.now() / 1000) + 1000.5,
				scopes: ['user:create'],
				expectedErrorPath: ['expiresAt'],
			},
			{
				name: 'expiresAt with string',
				expiresAt: 'invalid',
				scopes: ['user:create'],
				expectedErrorPath: ['expiresAt'],
			},
			{
				name: 'expiresAt with []',
				expiresAt: [],
				scopes: ['user:create'],
				expectedErrorPath: ['expiresAt'],
			},
			{
				name: 'expiresAt with {}',
				expiresAt: {},
				scopes: ['user:create'],
				expectedErrorPath: ['expiresAt'],
			},
		])('should fail validation for $name', ({ expiresAt, expectedErrorPath }) => {
			const result = CreateApiKeyRequestDto.safeParse({
				label: 'valid',
				expiresAt,
				scopes: ['user:create'],
			});

			expect(result.success).toBe(false);

			if (expectedErrorPath) {
				expect(result.error?.issues[0].path).toEqual(expectedErrorPath);
			}
		});
	});
});
