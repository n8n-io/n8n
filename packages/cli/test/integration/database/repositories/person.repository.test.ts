import { randomEmail, testDb } from '@n8n/backend-test-utils';
import {
	AuthIdentity,
	AuthIdentityRepository,
	GLOBAL_MEMBER_ROLE,
	Person,
	PersonRepository,
	ProjectRepository,
	ServiceAccount,
	User,
	type UserAvatarRecord,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { ScimUserRepository } from '@/modules/scim/database/scim-user.repository';

import { createMember, createUserWithMfaEnabled } from '../../shared/db/users';

describe('PersonRepository', () => {
	let personRepository: PersonRepository;

	beforeAll(async () => {
		await testDb.init();
		personRepository = Container.get(PersonRepository);
	});

	beforeEach(async () => {
		await testDb.truncate(['AuthIdentity', 'User']);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	async function createServiceAccount(attributes: Partial<ServiceAccount> = {}) {
		const table = Container.get(DataSource).getRepository(ServiceAccount);
		return await table.save(table.create({ role: GLOBAL_MEMBER_ROLE, ...attributes }));
	}

	async function reloadPerson(id: string) {
		return await Container.get(DataSource).getRepository(Person).findOneByOrFail({ id });
	}

	/** `ServiceAccount` has no `email` property, so read the stored column directly. */
	async function readStoredEmail(id: string) {
		const row = await Container.get(DataSource)
			.getRepository(User)
			.createQueryBuilder('user')
			.select('user.email', 'email')
			.where('user.id = :id', { id })
			.getRawOne<{ email: string | null }>();
		return row?.email;
	}

	/** `mfaEnabled` is protected on `ServiceAccount`, so write and read the stored column directly. */
	async function setStoredMfaEnabled(id: string) {
		// Typed as `Person` because `User` hides the column. The update targets `User`, so it reaches any kind.
		const columns: Partial<Person> = { mfaEnabled: true };
		await Container.get(DataSource)
			.createQueryBuilder()
			.update(User)
			.set(columns)
			.where('id = :id', { id })
			.execute();
	}

	async function readStoredMfaEnabled(id: string) {
		const row = await Container.get(DataSource)
			.getRepository(User)
			.createQueryBuilder('user')
			.select('user.mfaEnabled', 'mfaEnabled')
			.where('user.id = :id', { id })
			.getRawOne<{ mfaEnabled: boolean | number }>();
		return Boolean(row?.mfaEnabled);
	}

	describe('saveAvatarIfUnchanged', () => {
		it('refreshes the sign-in snapshot but never overwrites a newer choice', async () => {
			const { id } = await createMember();
			const picture: UserAvatarRecord = {
				source: 'sso',
				background: 'pink',
				sso: {
					storedAt: 'fs',
					storageKey: 'sso',
					hash: 'abc',
					mimeType: 'image/png',
					syncedAt: new Date().toISOString(),
				},
			};
			expect(await personRepository.saveAvatarIfUnchanged(id, null, picture)).toBe(true);
			const { avatar } = await reloadPerson(id);
			const updated = { ...picture, background: 'gray' as const };
			expect(await personRepository.saveAvatarIfUnchanged(id, avatar, updated)).toBe(true);

			expect(await personRepository.saveAvatarIfUnchanged(id, null, picture)).toBe(false);
			expect(await personRepository.saveAvatarIfUnchanged(id, avatar, picture)).toBe(false);
			expect((await reloadPerson(id)).avatar).toEqual(updated);
		});
	});

	describe('lookups', () => {
		it('finds a person by id and by email, but not a service account by id', async () => {
			const person = await createMember();
			const serviceAccount = await createServiceAccount();

			expect(await personRepository.findByIdWithRole(person.id)).toBeInstanceOf(Person);
			expect(await personRepository.findByIdWithAuthIdentities(person.id)).toBeInstanceOf(Person);
			expect(await personRepository.findByEmailWithAuthIdentities(person.email)).toBeInstanceOf(
				Person,
			);

			expect(await personRepository.findByIdWithRole(serviceAccount.id)).toBeNull();
			expect(await personRepository.findByIdWithAuthIdentities(serviceAccount.id)).toBeNull();
		});

		it('finds a person by LDAP id, but not a service account', async () => {
			const person = await createMember();
			const serviceAccount = await createServiceAccount();
			const identities = Container.get(AuthIdentityRepository);
			await identities.save(AuthIdentity.create(person, 'ldap-person', 'ldap'));
			await identities.save(AuthIdentity.create(serviceAccount, 'ldap-service', 'ldap'));

			expect((await personRepository.findByLdapId('ldap-person'))?.id).toBe(person.id);
			expect(await personRepository.findByLdapId('ldap-service')).toBeNull();
		});

		it('returns the emails of people only', async () => {
			const person = await createMember();
			const serviceAccount = await createServiceAccount();

			const emails = await personRepository.getEmailsByIds([person.id, serviceAccount.id]);

			expect(emails.map((e) => e.id)).toEqual([person.id]);
		});

		it('counts people with MFA, but not service accounts', async () => {
			await createUserWithMfaEnabled();
			const serviceAccount = await createServiceAccount();
			await setStoredMfaEnabled(serviceAccount.id);

			expect(await personRepository.countWithMfaEnabled()).toBe(1);
		});
	});

	describe('writes', () => {
		it('enables MFA and increments sessionGeneration for a person, but not a service account', async () => {
			const person = await createMember();
			const serviceAccount = await createServiceAccount();
			expect(person.sessionGeneration).toBe(0);

			const updated = await personRepository.enableMfa(person.id);

			expect(updated).not.toBeNull();
			expect(updated?.mfaEnabled).toBe(true);
			expect(updated?.sessionGeneration).toBe(1);
			expect(updated?.role?.slug).toBe(GLOBAL_MEMBER_ROLE.slug);

			const repeated = await personRepository.enableMfa(person.id);
			expect(repeated?.sessionGeneration).toBe(1);

			expect(await personRepository.enableMfa(serviceAccount.id)).toBeNull();
			expect(await readStoredMfaEnabled(serviceAccount.id)).toBe(false);
		});

		it('disables MFA and increments sessionGeneration only when MFA was enabled', async () => {
			const { user } = await createUserWithMfaEnabled();
			expect(user.sessionGeneration).toBe(0);

			await personRepository.disableMfa(user.id);

			const afterDisable = await reloadPerson(user.id);
			expect(afterDisable.mfaEnabled).toBe(false);
			expect(afterDisable.mfaSecret).toBeNull();
			expect(afterDisable.mfaRecoveryCodes).toEqual([]);
			expect(afterDisable.sessionGeneration).toBe(1);

			// Clearing a pending setup when MFA is not enabled keeps sessionGeneration unchanged.
			const pendingPerson = await createMember();
			pendingPerson.mfaSecret = 'pending-secret';
			pendingPerson.mfaRecoveryCodes = ['code-1'];
			await personRepository.save(pendingPerson);

			await personRepository.disableMfa(pendingPerson.id);

			const afterPendingClear = await reloadPerson(pendingPerson.id);
			expect(afterPendingClear.mfaEnabled).toBe(false);
			expect(afterPendingClear.mfaSecret).toBeNull();
			expect(afterPendingClear.mfaRecoveryCodes).toEqual([]);
			expect(afterPendingClear.sessionGeneration).toBe(0);
		});

		it('does not disable MFA of a service account', async () => {
			const serviceAccount = await createServiceAccount();
			await setStoredMfaEnabled(serviceAccount.id);

			await personRepository.disableMfa(serviceAccount.id);

			expect(await readStoredMfaEnabled(serviceAccount.id)).toBe(true);
		});

		it('saves survey answers of a person', async () => {
			const person = await createMember();

			await personRepository.saveSurveyAnswers(person.id, { companySize: '20-99' });

			const reloaded = await reloadPerson(person.id);
			expect(reloaded.personalizationAnswers).toEqual({ companySize: '20-99' });
		});
	});

	describe('changeEmail()', () => {
		it('changes the email and renames the personal project when the current email matches', async () => {
			const person = await createMember();
			const newEmail = randomEmail();

			const result = await personRepository.changeEmail(person.id, person.email, newEmail);

			expect(result).toBe('changed');
			const updated = await reloadPerson(person.id);
			expect(updated.email).toBe(newEmail);

			const project = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
				person.id,
			);
			expect(project.name).toContain(newEmail);
		});

		it('does not change the email when the current email does not match', async () => {
			const person = await createMember();

			const result = await personRepository.changeEmail(
				person.id,
				'stale@example.com',
				randomEmail(),
			);

			expect(result).toBe('stale');
			const updated = await reloadPerson(person.id);
			expect(updated.email).toBe(person.email);
		});

		it('reports when another account already owns the target email', async () => {
			const person = await createMember();
			const otherPerson = await createMember();

			const result = await personRepository.changeEmail(person.id, person.email, otherPerson.email);

			expect(result).toBe('email-taken');
		});

		it('does not change the email of a service account', async () => {
			const serviceAccount = await createServiceAccount();

			// Pass the stored (null) email, so only the Person filter can return 'stale'.
			const result = await personRepository.changeEmail(
				serviceAccount.id,
				null as unknown as string,
				randomEmail(),
			);

			expect(result).toBe('stale');
			expect(await readStoredEmail(serviceAccount.id)).toBeNull();
		});
	});

	describe('setAnalyticsUserIdIfUnset()', () => {
		const firstId = '019b2a6e-1111-7000-8000-000000000001';
		const secondId = '019b2a6e-2222-7000-8000-000000000002';

		it('stores the id when the person has none, and returns it', async () => {
			const person = await createMember();

			expect(await personRepository.setAnalyticsUserIdIfUnset(person.id, firstId)).toBe(firstId);
			expect(await personRepository.findAnalyticsUserId(person.id)).toBe(firstId);
		});

		it('keeps the stored id, and returns it instead of the given one', async () => {
			const person = await createMember();
			await personRepository.setAnalyticsUserIdIfUnset(person.id, firstId);

			expect(await personRepository.setAnalyticsUserIdIfUnset(person.id, secondId)).toBe(firstId);
			expect(await personRepository.findAnalyticsUserId(person.id)).toBe(firstId);
		});

		it('does not load the id with the person', async () => {
			const person = await createMember();
			await personRepository.setAnalyticsUserIdIfUnset(person.id, firstId);

			expect(await reloadPerson(person.id)).not.toHaveProperty('analyticsUserId');
		});

		it('returns null for an id that is not a person', async () => {
			const serviceAccount = await createServiceAccount();

			expect(
				await personRepository.setAnalyticsUserIdIfUnset(serviceAccount.id, firstId),
			).toBeNull();
			expect(
				await personRepository.setAnalyticsUserIdIfUnset(
					'0e9f4d36-5a49-4c55-bb5f-9d8b9b7f0009',
					firstId,
				),
			).toBeNull();
		});
	});

	describe('forCloudHooks()', () => {
		it('returns people only', async () => {
			const person = await createMember();
			await createServiceAccount();

			const users = await personRepository.forCloudHooks().find();

			expect(users.map((u) => u.id)).toEqual([person.id]);
			expect(await personRepository.forCloudHooks().count()).toBe(1);
		});
	});

	describe('ScimUserRepository.findPage()', () => {
		it('lists people only', async () => {
			const person = await createMember();
			await createServiceAccount();

			const [users, total] = await Container.get(ScimUserRepository).findPage(
				{ skip: 0, take: 10 },
				{},
			);

			expect(users.map((u) => u.id)).toEqual([person.id]);
			expect(total).toBe(1);
		});
	});

	describe('users list', () => {
		it('lists and counts persons only', async () => {
			const person = await createMember();
			await createServiceAccount();

			const { users, count } = await personRepository.listUsers({
				filter: {},
				take: 10,
				skip: 0,
			});

			expect(users.map((u) => u.id)).toEqual([person.id]);
			expect(count).toBe(1);
			await expect(personRepository.countUserListStatuses({})).resolves.toEqual({
				all: 1,
				active: 1,
				deactivated: 0,
			});
		});
	});
});
