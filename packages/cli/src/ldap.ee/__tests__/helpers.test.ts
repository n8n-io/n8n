import { mockInstance } from '@n8n/backend-test-utils';
import { generateNanoId, AuthIdentity, User, UserRepository } from '@n8n/db';

import * as helpers from '@/ldap.ee/helpers.ee';

const userRepository = mockInstance(UserRepository);

describe('Ldap/helpers', () => {
	describe('createFilter', () => {
		test('should wrap the inner filter with the default objectClass discriminator when no userFilter is configured', () => {
			const result = helpers.createFilter('(uid=alice)', '');

			expect(result).toBe('(&(|(objectClass=person)(objectClass=user))(uid=alice))');
		});

		test('should produce a balanced filter when userFilter is configured', () => {
			const result = helpers.createFilter('(uid=alice)', '(objectClass=inetOrgPerson)');

			expect(result).toBe('(&(objectClass=inetOrgPerson)(uid=alice))');
			// Sanity check: every opening paren has a matching closing paren.
			const opens = (result.match(/\(/g) ?? []).length;
			const closes = (result.match(/\)/g) ?? []).length;
			expect(opens).toBe(closes);
		});

		test('should fall through to the default discriminator when userFilter is empty', () => {
			const result = helpers.createFilter('(uid=alice)', '');

			expect(result).toContain('(|(objectClass=person)(objectClass=user))');
		});

		test('should interpolate the inner filter verbatim (caller is responsible for escaping)', () => {
			// The contract: the caller passes an already-escaped filter fragment.
			// createFilter must not re-escape or mutate it.
			const preEscaped = '(uid=alice\\2a)';
			const result = helpers.createFilter(preEscaped, '');

			expect(result).toContain(preEscaped);
		});
	});

	describe('escapeFilter', () => {
		test.each([
			['*', '\\2a'],
			['(', '\\28'],
			[')', '\\29'],
			['\\', '\\5c'],
			['\0', '\\00'],
		])('should escape %p as %p', (input, expected) => {
			expect(helpers.escapeFilter(input)).toBe(expected);
		});

		test('should escape combined special characters in a single string', () => {
			expect(helpers.escapeFilter('alice*')).toBe('alice\\2a');
			expect(helpers.escapeFilter('*)(uid=*')).toBe('\\2a\\29\\28uid=\\2a');
			expect(helpers.escapeFilter('alice\\)')).toBe('alice\\5c\\29');
		});

		test('should pass through strings without special characters unchanged', () => {
			expect(helpers.escapeFilter('alice')).toBe('alice');
			expect(helpers.escapeFilter('')).toBe('');
			expect(helpers.escapeFilter('user@example.com')).toBe('user@example.com');
		});
	});

	describe('updateLdapUserOnLocalDb', () => {
		// We need to use `save` so that that the subscriber in
		// packages/@n8n/db/src/entities/Project.ts receives the full user.
		// With `update` it would only receive the updated fields, e.g. the `id`
		// would be missing.
		test('does not use `Repository.update`, but `Repository.save` instead', async () => {
			//
			// ARRANGE
			//
			const user = Object.assign(new User(), { id: generateNanoId() } as User);
			const authIdentity = Object.assign(new AuthIdentity(), {
				user: { id: user.id },
			} as AuthIdentity);
			const data: Partial<User> = { firstName: 'Nathan', lastName: 'Nathaniel' };

			userRepository.findOneBy.mockResolvedValueOnce(user);

			//
			// ACT
			//
			await helpers.updateLdapUserOnLocalDb(authIdentity, data);

			//
			// ASSERT
			//
			expect(userRepository.save).toHaveBeenCalledWith({ ...user, ...data }, { transaction: true });
			expect(userRepository.update).not.toHaveBeenCalled();
		});
	});
});
