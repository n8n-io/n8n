import { CreateServiceAccountDto } from '../create-service-account.dto';

describe('CreateServiceAccountDto', () => {
	test('accepts a name, a description and a role, and trims them', () => {
		const result = CreateServiceAccountDto.safeParse({
			name: '  Deploy bot ',
			description: ' Deploys workflows ',
			role: ' global:member ',
		});

		expect(result.success).toBe(true);
		expect(result.data).toEqual({
			name: 'Deploy bot',
			description: 'Deploys workflows',
			role: 'global:member',
		});
	});

	test('accepts a request without a description', () => {
		expect(CreateServiceAccountDto.safeParse({ name: 'Bot', role: 'global:member' }).success).toBe(
			true,
		);
	});

	test.each([
		['a blank name', { name: '   ', role: 'global:member' }],
		['a name longer than 128 characters', { name: 'a'.repeat(129), role: 'global:member' }],
		[
			'a description longer than 512 characters',
			{ name: 'Bot', description: 'a'.repeat(513), role: 'global:member' },
		],
		['no role', { name: 'Bot' }],
		['a blank role', { name: 'Bot', role: ' ' }],
	])('refuses %s', (_, body) => {
		expect(CreateServiceAccountDto.safeParse(body).success).toBe(false);
	});
});
