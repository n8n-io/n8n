import { creatorName } from '@/features/settings/users/users.utils';

describe('creatorName', () => {
	it('gives the full name of the creator', () => {
		expect(
			creatorName({ id: 'u-1', firstName: 'Jan', lastName: 'Ostrowka', email: 'jan@example.com' }),
		).toBe('Jan Ostrowka');
	});

	it('gives the email of a creator without a name', () => {
		expect(
			creatorName({ id: 'u-1', firstName: null, lastName: null, email: 'jan@example.com' }),
		).toBe('jan@example.com');
	});

	it('gives nothing when no user created it', () => {
		expect(creatorName(null)).toBe('');
	});
});
