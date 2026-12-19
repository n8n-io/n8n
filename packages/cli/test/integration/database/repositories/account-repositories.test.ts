import { createTeamProject, testDb } from '@n8n/backend-test-utils';
import {
	accountFullName,
	AiPreferenceRepository,
	User,
	UserRepository,
	GLOBAL_AGENT_ROLE,
	GLOBAL_MEMBER_ROLE,
	isServiceAccount,
	isPerson,
	ServiceAccount,
	ServiceAccountDetails,
	ServiceAccountRepository,
	Person,
	PersonRepository,
	ProjectRelationRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, EntityManager, type Repository } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { createMember } from '../../shared/db/users';

describe('UserRepository (both kinds)', () => {
	let userRepository: UserRepository;
	// TypeORM repositories of the child entities. They show the `kind` filter on each query.
	let personTable: Repository<Person>;
	let serviceAccountTable: Repository<ServiceAccount>;

	beforeAll(async () => {
		await testDb.init();
		userRepository = Container.get(UserRepository);
		const dataSource = Container.get(DataSource);
		personTable = dataSource.getRepository(Person);
		serviceAccountTable = dataSource.getRepository(ServiceAccount);
	});

	beforeEach(async () => {
		await testDb.truncate(['AiPreference', 'Project', 'User']);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	async function createServiceAccount(name = 'Deploy bot') {
		return await Container.get(ServiceAccountRepository).create({
			name,
			role: GLOBAL_MEMBER_ROLE,
		});
	}

	it('stores each account with its kind and loads it as its child entity', async () => {
		const person = await createMember();
		const serviceAccount = await createServiceAccount();

		const users = await userRepository.find({ relations: ['role'] });
		const byId = new Map(users.map((user) => [user.id, user]));

		expect(byId.get(person.id)).toBeInstanceOf(Person);
		expect(byId.get(person.id)?.kind).toBe('person');
		expect(byId.get(serviceAccount.id)).toBeInstanceOf(ServiceAccount);
		expect(byId.get(serviceAccount.id)?.kind).toBe('service');
		expect(byId.get(serviceAccount.id)?.role.slug).toBe(GLOBAL_MEMBER_ROLE.slug);
	});

	it('saves a new User() as a person', async () => {
		const saved = await userRepository.save(
			Object.assign(new User(), { role: GLOBAL_MEMBER_ROLE }),
		);

		const loaded = await userRepository.findOneBy({ id: saved.id });

		expect(loaded).toBeInstanceOf(Person);
		expect(loaded?.kind).toBe('person');
	});

	it('saves a created User as a person', async () => {
		const saved = await userRepository.save(userRepository.create({ role: GLOBAL_MEMBER_ROLE }));

		const loaded = await userRepository.findOneBy({ id: saved.id });

		expect(loaded).toBeInstanceOf(Person);
		expect(loaded?.kind).toBe('person');
	});

	it('sets the kind on a newly saved account', async () => {
		const serviceAccount = await createServiceAccount();
		const person = await personTable.save(personTable.create({ role: GLOBAL_MEMBER_ROLE }));

		expect(serviceAccount.kind).toBe('service');
		expect(person.kind).toBe('person');
	});

	it('does not change the kind on update', async () => {
		const serviceAccount = await createServiceAccount();

		await userRepository.update({ id: serviceAccount.id }, {
			kind: 'person',
			disabled: true,
		} as Partial<User>);

		const loaded = await userRepository.findOneBy({ id: serviceAccount.id });
		expect(loaded).toBeInstanceOf(ServiceAccount);
		expect(loaded?.disabled).toBe(true);
	});

	it('returns a bare User for a partial select, which neither guard accepts', async () => {
		const serviceAccount = await createServiceAccount();

		const [partial] = await userRepository.find({
			select: { id: true },
			where: { id: serviceAccount.id },
		});

		expect(isPerson(partial)).toBe(false);
		expect(isServiceAccount(partial)).toBe(false);
		expect(JSON.stringify(Object.assign(partial, { password: 'secret' }))).not.toContain('secret');
	});

	it('declares every lifecycle hook on User, so it runs on both kinds', () => {
		const { ownListeners } = Container.get(DataSource).getMetadata(User);

		// A hook declared on a child runs on rows of the other child too, and fails there.
		const declaredOnChild = ownListeners.filter(
			({ target }) =>
				target !== User && !(typeof target === 'function' && User.prototype instanceof target),
		);
		expect(declaredOnChild.map(({ propertyName }) => propertyName)).toEqual([]);
	});

	describe('Person entity', () => {
		it('saves a plain object twice without a NOT NULL error', async () => {
			const person = await createMember();
			const partial: Partial<Person> = { id: person.id, firstName: 'Ada' };

			await personTable.save(partial);
			partial.firstName = 'Grace';

			await expect(personTable.save(partial)).resolves.toBeDefined();
		});

		it('does not return service accounts', async () => {
			const person = await createMember();
			const serviceAccount = await createServiceAccount();

			const users = await personTable.find();
			const fromQueryBuilder = await personTable.createQueryBuilder('user').getMany();

			expect(users.map((user) => user.id)).toEqual([person.id]);
			expect(fromQueryBuilder.map((user) => user.id)).toEqual([person.id]);
			expect(await personTable.findOneBy({ id: serviceAccount.id })).toBeNull();
			expect(await personTable.count()).toBe(1);
		});

		it('does not delete service accounts', async () => {
			const serviceAccount = await createServiceAccount();

			await personTable.delete({});

			expect(await serviceAccountTable.existsBy({ id: serviceAccount.id })).toBe(true);
		});
	});

	describe('service account details', () => {
		it('loads the details of a service account without asking for them', async () => {
			const person = await createMember();
			const serviceAccount = await createServiceAccount();

			const users = await userRepository.find({ relations: ['role'] });
			const byId = new Map(users.map((user) => [user.id, user]));

			expect(accountFullName(byId.get(serviceAccount.id)!)).toBe('Deploy bot');
			expect(accountFullName(byId.get(person.id)!)).toBe(`${person.firstName} ${person.lastName}`);
		});

		it('loads a service account with its details when it finds it by id', async () => {
			const serviceAccount = await createServiceAccount();

			const loaded = await userRepository.findByIdWithRole(serviceAccount.id);

			expect(loaded).toBeInstanceOf(ServiceAccount);
			expect(accountFullName(loaded!)).toBe('Deploy bot');
		});

		it('loads the details of a service account reached through a relation', async () => {
			const serviceAccount = await createServiceAccount();
			const project = await createTeamProject(undefined, serviceAccount);

			const relations = await Container.get(ProjectRelationRepository).find({
				where: { projectId: project.id },
				relations: { user: true },
			});

			expect(relations.map(({ user }) => accountFullName(user))).toEqual(['Deploy bot']);
		});
	});

	describe('names by ids', () => {
		it('names each kind only through its own repository', async () => {
			const person = await createMember();
			const serviceAccount = await createServiceAccount();
			const ids = [person.id, serviceAccount.id, '00000000-0000-4000-8000-000000000000'];

			const people = await Container.get(PersonRepository).getNamesByIds(ids);
			const serviceAccounts = await Container.get(ServiceAccountRepository).findNamesByIds(ids);

			expect(people).toEqual([
				expect.objectContaining({
					id: person.id,
					firstName: person.firstName,
					lastName: person.lastName,
				}),
			]);
			expect(serviceAccounts).toEqual([{ id: serviceAccount.id, name: 'Deploy bot' }]);
		});
	});

	describe('PersonRepository', () => {
		it('finds a person by id, but not a service account', async () => {
			const personRepository = Container.get(PersonRepository);
			const person = await createMember();
			const serviceAccount = await createServiceAccount();

			expect(await personRepository.findById(person.id)).toBeInstanceOf(Person);
			expect(await personRepository.findById(serviceAccount.id)).toBeNull();
		});

		it('finds people by ids, but not service accounts', async () => {
			const personRepository = Container.get(PersonRepository);
			const person = await createMember();
			const serviceAccount = await createServiceAccount();

			const found = await personRepository.findManyByIds([person.id, serviceAccount.id]);

			expect(found.map(({ id }) => id)).toEqual([person.id]);
		});

		it('finds the people with an eligible role, but not a service account with it', async () => {
			const personRepository = Container.get(PersonRepository);
			const person = await createMember();
			const serviceAccount = await createServiceAccount();
			const query = {
				projectId: 'no-project',
				projectRoleSlugs: [],
				globalRoleSlugs: [GLOBAL_MEMBER_ROLE.slug],
			};

			const accounts = await userRepository.findEligibleByProjectOrGlobalRoles(query);
			const people = await personRepository.findEligibleByProjectOrGlobalRoles(query);

			expect(accounts.map(({ id }) => id).sort()).toEqual([person.id, serviceAccount.id].sort());
			expect(people.map(({ id }) => id)).toEqual([person.id]);
		});
	});

	describe('relations', () => {
		it('loads a service account that acted as a ServiceAccount', async () => {
			const serviceAccount = await createServiceAccount();
			const project = await createTeamProject();
			const preferences = Container.get(AiPreferenceRepository);
			const { id } = await preferences.save(
				preferences.create({
					id: randomUUID(),
					content: 'Rule.',
					source: 'ui',
					projectId: project.id,
					createdById: serviceAccount.id,
				}),
			);

			const loaded = await preferences.findOneOrFail({
				where: { id },
				relations: { createdBy: true },
			});

			expect(loaded.createdBy).toBeInstanceOf(ServiceAccount);
		});
	});

	describe('testDb.truncate', () => {
		it("clears people and service accounts for 'User'", async () => {
			await createMember();
			await createServiceAccount();

			await testDb.truncate(['User']);

			expect(await userRepository.count()).toBe(0);
		});

		it("clears only service accounts for 'ServiceAccount'", async () => {
			const person = await createMember();
			await createServiceAccount();

			await testDb.truncate(['ServiceAccount']);

			const users = await userRepository.find();
			expect(users.map((user) => user.id)).toEqual([person.id]);
		});
	});

	describe('ServiceAccount entity', () => {
		it('does not return people', async () => {
			await createMember();
			const serviceAccount = await createServiceAccount();

			const serviceAccounts = await serviceAccountTable.find();

			expect(serviceAccounts.map((account) => account.id)).toEqual([serviceAccount.id]);
		});
	});

	describe('ServiceAccountRepository', () => {
		it('finds a service account by id, but not a person', async () => {
			const serviceAccountRepository = Container.get(ServiceAccountRepository);
			const person = await createMember();
			const serviceAccount = await createServiceAccount();

			expect(await serviceAccountRepository.findById(serviceAccount.id)).toBeInstanceOf(
				ServiceAccount,
			);
			expect(await serviceAccountRepository.findById(person.id)).toBeNull();
		});

		it('creates a service account with a name and loads the name with it', async () => {
			const serviceAccountRepository = Container.get(ServiceAccountRepository);

			const created = await createServiceAccount('Deploy bot');
			const loaded = await serviceAccountRepository.findById(created.id);

			expect(created).toBeInstanceOf(ServiceAccount);
			expect(created.kind).toBe('service');
			expect(created.details.name).toBe('Deploy bot');
			expect(loaded).toBeInstanceOf(ServiceAccount);
			expect(loaded?.details).toBeInstanceOf(ServiceAccountDetails);
			expect(loaded?.details.name).toBe('Deploy bot');
		});

		it('creates an agent service account with the agent role, no scopes and no project memberships', async () => {
			const serviceAccountRepository = Container.get(ServiceAccountRepository);

			const created = await serviceAccountRepository.create({
				name: 'Support agent',
				role: GLOBAL_AGENT_ROLE,
			});

			const loaded = await userRepository.findOneOrFail({
				where: { id: created.id },
				relations: { role: { scopes: true } },
			});
			expect(loaded.role.slug).toBe('global:agent');
			expect(loaded.role.systemRole).toBe(true);
			expect(loaded.role.scopes).toEqual([]);

			const memberships = await Container.get(ProjectRelationRepository).find({
				where: { userId: created.id, project: { type: 'team' } },
			});
			expect(memberships).toEqual([]);
		});

		it.each([
			['an empty name', ''],
			['a blank name', '   '],
		])('rejects %s and creates nothing', async (_, name) => {
			await expect(createServiceAccount(name)).rejects.toThrow('A service account needs a name');

			expect(await serviceAccountTable.count()).toBe(0);
		});

		it('creates nothing when the details cannot be saved', async () => {
			const save = EntityManager.prototype.save;
			const spy = vi.spyOn(EntityManager.prototype, 'save').mockImplementation(async function (
				this: EntityManager,
				...args: unknown[]
			) {
				if (args[0] instanceof ServiceAccountDetails) {
					throw new Error('details insert failed');
				}
				return await (save as (...a: unknown[]) => Promise<unknown>).apply(this, args);
			});

			try {
				await expect(createServiceAccount()).rejects.toThrow('details insert failed');
			} finally {
				spy.mockRestore();
			}

			expect(await serviceAccountTable.count()).toBe(0);
		});
	});

	describe('ServiceAccountDetails entity', () => {
		let detailsTable: Repository<ServiceAccountDetails>;

		beforeAll(() => {
			detailsTable = Container.get(DataSource).getRepository(ServiceAccountDetails);
		});

		it('is deleted with its service account', async () => {
			const { id } = await createServiceAccount('Short-lived bot');

			await serviceAccountTable.delete({ id });

			expect(await detailsTable.existsBy({ userId: id })).toBe(false);
		});

		it('cannot be saved without a name', async () => {
			const serviceAccount = await createServiceAccount();
			await detailsTable.delete({ userId: serviceAccount.id });

			await expect(
				detailsTable.save(detailsTable.create({ userId: serviceAccount.id })),
			).rejects.toThrow();
		});
	});
});
