import { UpdateServiceAccountDto } from '../update-service-account.dto';

describe('UpdateServiceAccountDto', () => {
	test.each([
		['a name', { name: ' New name ' }, { name: 'New name' }],
		['a description', { description: ' Runs deploys ' }, { description: 'Runs deploys' }],
		['an empty description, to remove it', { description: '' }, { description: '' }],
		['a role', { role: 'global:member' }, { role: 'global:member' }],
		['nothing', {}, {}],
	])('accepts %s', (_, body, expected) => {
		const result = UpdateServiceAccountDto.safeParse(body);

		expect(result.success).toBe(true);
		expect(result.data).toEqual(expected);
	});

	test.each([
		['a blank name', { name: '  ' }],
		['a name longer than 128 characters', { name: 'a'.repeat(129) }],
		['a description longer than 512 characters', { description: 'a'.repeat(513) }],
		['a blank role', { role: ' ' }],
	])('refuses %s', (_, body) => {
		expect(UpdateServiceAccountDto.safeParse(body).success).toBe(false);
	});
});
