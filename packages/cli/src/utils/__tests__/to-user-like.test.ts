import { Person, ServiceAccount, ServiceAccountDetails, User } from '@n8n/db';
import type { Role } from '@n8n/db';

import { toUserLike } from '@/utils/to-user-like';

const role = { slug: 'global:member' } as Role;

describe('toUserLike', () => {
	it('should carry the email, the names and the kind of a person', () => {
		const person = Object.assign(new Person(), {
			id: 'person-1',
			email: 'ada@example.com',
			firstName: 'Ada',
			lastName: 'Lovelace',
			role,
		});

		expect(toUserLike(person)).toEqual({
			id: 'person-1',
			email: 'ada@example.com',
			firstName: 'Ada',
			lastName: 'Lovelace',
			role,
			userKind: 'person',
		});
	});

	it('should carry the kind of a service account, and its name as the first name', () => {
		const serviceAccount = Object.assign(new ServiceAccount(), {
			id: 'sa-1',
			details: Object.assign(new ServiceAccountDetails(), { name: 'Deploy bot' }),
			role,
		});

		expect(toUserLike(serviceAccount)).toEqual({
			id: 'sa-1',
			firstName: 'Deploy bot',
			role,
			userKind: 'service',
		});
	});

	it('should carry the kind of a service account whose details are not loaded', () => {
		const serviceAccount = Object.assign(new ServiceAccount(), { id: 'sa-1', role });

		expect(toUserLike(serviceAccount)).toEqual({ id: 'sa-1', role, userKind: 'service' });
	});

	it('should carry no kind for an account of unknown kind', () => {
		// The class initializer says `person`, but only a child entity proves the kind.
		const account = Object.assign(new User(), { id: 'user-1', role });

		expect(account.kind).toBe('person');
		expect(toUserLike(account)).toEqual({ id: 'user-1', role });
	});
});
