import { Container } from '@n8n/di';
import type { EntityManager, SelectQueryBuilder, UpdateQueryBuilder } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import {
	Person,
	ProjectRelation,
	Role,
	ServiceAccount,
	ServiceAccountDetails,
	User,
} from '../../entities';
import { TransactionRunner, type OperationContext } from '../../services/transaction';
import { TypeOrmTransaction } from '../../services/typeorm-transaction';
import { mockEntityManager } from '../../utils/test-utils/mock-entity-manager';
import { RoleRepository } from '../role.repository';

describe('RoleRepository', () => {
	const entityManager = mockEntityManager(ProjectRelation);
	const transactionRunner = mock<TransactionRunner>();
	Container.set(TransactionRunner, transactionRunner);
	const roleRepository = Container.get(RoleRepository);

	beforeEach(() => {
		vi.resetAllMocks();
		transactionRunner.run.mockImplementation(
			async (ctx: OperationContext, fn: (c: OperationContext) => Promise<unknown>) => await fn(ctx),
		);
	});

	const person = Object.assign(new Person(), {
		id: 'person-1',
		email: 'ada@example.com',
		firstName: 'Ada',
		lastName: 'Lovelace',
	});
	const serviceAccount = Object.assign(new ServiceAccount(), {
		id: 'service-1',
		details: Object.assign(new ServiceAccountDetails(), { name: 'Deploy bot' }),
	});

	describe('findUsersWithGlobalRole', () => {
		it('loads the accounts of both kinds that hold the role', async () => {
			entityManager.find.mockResolvedValueOnce([]);

			await roleRepository.findUsersWithGlobalRole('global:member');

			expect(entityManager.find).toHaveBeenCalledWith(User, {
				where: { role: { slug: 'global:member' } },
			});
		});

		it('builds an entry with the kind for a person and for a service account', async () => {
			entityManager.find.mockResolvedValueOnce([person, serviceAccount]);

			const members = await roleRepository.findUsersWithGlobalRole('global:member');

			expect(members).toEqual([
				{
					userId: 'person-1',
					firstName: 'Ada',
					lastName: 'Lovelace',
					email: 'ada@example.com',
					role: 'global:member',
					kind: 'person',
				},
				{
					userId: 'service-1',
					firstName: 'Deploy bot',
					lastName: null,
					email: '',
					role: 'global:member',
					kind: 'service',
				},
			]);
		});
	});

	describe('findAllProjectMembers', () => {
		it('loads the members without the role and its eager scopes', async () => {
			entityManager.find.mockResolvedValueOnce([]);

			await roleRepository.findAllProjectMembers('project-1', 'project:editor');

			expect(entityManager.find).toHaveBeenCalledWith(ProjectRelation, {
				where: { projectId: 'project-1', role: { slug: 'project:editor' } },
				relations: { user: true },
			});
		});

		it('builds an entry with the kind for a person and for a service account', async () => {
			entityManager.find.mockResolvedValueOnce([{ user: person }, { user: serviceAccount }]);

			const members = await roleRepository.findAllProjectMembers('project-1', 'project:editor');

			expect(members).toEqual([
				{
					userId: 'person-1',
					firstName: 'Ada',
					lastName: 'Lovelace',
					email: 'ada@example.com',
					role: 'project:editor',
					kind: 'person',
				},
				{
					userId: 'service-1',
					firstName: 'Deploy bot',
					lastName: null,
					email: '',
					role: 'project:editor',
					kind: 'service',
				},
			]);
		});

		it('sends an empty email for a person without one', async () => {
			const personWithoutEmail = Object.assign(new Person(), {
				id: 'person-2',
				email: null,
				firstName: null,
				lastName: null,
			});
			entityManager.find.mockResolvedValueOnce([{ user: personWithoutEmail }]);

			const members = await roleRepository.findAllProjectMembers('project-1', 'project:editor');

			expect(members).toEqual([
				{
					userId: 'person-2',
					firstName: null,
					lastName: null,
					email: '',
					role: 'project:editor',
					kind: 'person',
				},
			]);
		});
	});

	describe('findUserIdsWithRole', () => {
		const createSelectQb = (rows: Array<{ userId: string }>) => {
			const qb = mock<SelectQueryBuilder<User | ProjectRelation>>();
			qb.select.mockReturnThis();
			qb.distinct.mockReturnThis();
			qb.where.mockReturnThis();
			qb.getRawMany.mockResolvedValue(rows);
			return qb;
		};

		it('returns user IDs holding a global role', async () => {
			const qb = createSelectQb([{ userId: 'user-1' }, { userId: 'user-2' }]);
			entityManager.createQueryBuilder.mockReturnValueOnce(qb as never);

			const userIds = await roleRepository.findUserIdsWithRole({
				slug: 'global:custom',
				roleType: 'global',
			});

			expect(entityManager.createQueryBuilder).toHaveBeenCalledWith(User, 'user');
			expect(qb.select).toHaveBeenCalledWith('user.id', 'userId');
			expect(qb.where).toHaveBeenCalledWith('user.roleSlug = :roleSlug', {
				roleSlug: 'global:custom',
			});
			expect(userIds).toEqual(['user-1', 'user-2']);
		});

		it('returns distinct user IDs holding a project role', async () => {
			const qb = createSelectQb([{ userId: 'user-1' }, { userId: 'user-3' }]);
			entityManager.createQueryBuilder.mockReturnValueOnce(qb as never);

			const userIds = await roleRepository.findUserIdsWithRole({
				slug: 'project:custom',
				roleType: 'project',
			});

			expect(entityManager.createQueryBuilder).toHaveBeenCalledWith(ProjectRelation, 'pr');
			expect(qb.select).toHaveBeenCalledWith('pr.userId', 'userId');
			expect(qb.distinct).toHaveBeenCalledWith(true);
			expect(qb.where).toHaveBeenCalledWith('pr.role = :roleSlug', {
				roleSlug: 'project:custom',
			});
			expect(userIds).toEqual(['user-1', 'user-3']);
		});

		it('uses the transaction manager when an active OperationContext is passed', async () => {
			const txManager = mock<EntityManager>();
			const qb = createSelectQb([{ userId: 'user-tx' }]);
			txManager.createQueryBuilder.mockReturnValueOnce(qb as never);

			const ctx: OperationContext = { trx: new TypeOrmTransaction(txManager) };
			const userIds = await roleRepository.findUserIdsWithRole(
				{ slug: 'global:custom', roleType: 'global' },
				ctx,
			);

			expect(txManager.createQueryBuilder).toHaveBeenCalledWith(User, 'user');
			expect(entityManager.createQueryBuilder).not.toHaveBeenCalled();
			expect(userIds).toEqual(['user-tx']);
		});

		it('returns an empty array for non-user role types', async () => {
			const userIds = await roleRepository.findUserIdsWithRole({
				slug: 'credential:owner',
				roleType: 'credential',
			});

			expect(userIds).toEqual([]);
			expect(entityManager.createQueryBuilder).not.toHaveBeenCalled();
		});
	});

	describe('reassignUsersAndRemove', () => {
		const createUpdateQb = () => {
			const qb = mock<UpdateQueryBuilder<User | ProjectRelation>>();
			qb.update.mockReturnThis();
			qb.set.mockReturnThis();
			qb.where.mockReturnThis();
			qb.execute.mockResolvedValue({ affected: 1, raw: [], generatedMaps: [] });
			return qb;
		};

		it('reassigns project members and deletes the role inside the provided transaction context', async () => {
			const txManager = mock<EntityManager>();
			const updateQb = createUpdateQb();
			txManager.createQueryBuilder.mockReturnValueOnce(updateQb as never);
			txManager.delete.mockResolvedValueOnce({ affected: 1, raw: [] });

			const ctx: OperationContext = { trx: new TypeOrmTransaction(txManager) };
			const role = Object.assign(new Role(), {
				slug: 'project:custom',
				roleType: 'project',
			});

			await roleRepository.reassignUsersAndRemove(role, 'project:viewer', ctx);

			expect(transactionRunner.run).toHaveBeenCalledWith(ctx, expect.any(Function));
			expect(updateQb.update).toHaveBeenCalledWith(ProjectRelation);
			expect(updateQb.set).toHaveBeenCalledWith({ role: { slug: 'project:viewer' } });
			expect(updateQb.where).toHaveBeenCalledWith('role = :fromSlug', {
				fromSlug: 'project:custom',
			});
			expect(txManager.delete).toHaveBeenCalledWith(Role, { slug: 'project:custom' });
		});

		it('reassigns global users and deletes the role when no context is passed', async () => {
			const updateQb = createUpdateQb();
			entityManager.createQueryBuilder.mockReturnValueOnce(updateQb as never);
			entityManager.delete.mockResolvedValueOnce({ affected: 1, raw: [] });

			const role = Object.assign(new Role(), {
				slug: 'global:custom',
				roleType: 'global',
			});

			await roleRepository.reassignUsersAndRemove(role, 'global:member');

			expect(transactionRunner.run).toHaveBeenCalledWith({}, expect.any(Function));
			expect(updateQb.update).toHaveBeenCalledWith(User);
			expect(updateQb.set).toHaveBeenCalledWith({ role: { slug: 'global:member' } });
			expect(updateQb.where).toHaveBeenCalledWith('roleSlug = :fromSlug', {
				fromSlug: 'global:custom',
			});
			expect(entityManager.delete).toHaveBeenCalledWith(Role, { slug: 'global:custom' });
		});
	});

	describe('findBySlug', () => {
		it('uses the transaction manager when an active OperationContext is passed', async () => {
			const txManager = mock<EntityManager>();
			const role = Object.assign(new Role(), { slug: 'project:custom', scopes: [] });
			txManager.findOne.mockResolvedValueOnce(role);

			const ctx: OperationContext = { trx: new TypeOrmTransaction(txManager) };
			const found = await roleRepository.findBySlug('project:custom', ctx);

			expect(txManager.findOne).toHaveBeenCalledWith(Role, {
				where: { slug: 'project:custom' },
				relations: ['scopes'],
			});
			expect(entityManager.findOne).not.toHaveBeenCalled();
			expect(found).toBe(role);
		});
	});

	describe('updateRole', () => {
		it('runs inside the provided OperationContext when ctx is given', async () => {
			const txManager = mock<EntityManager>();
			const existingRole = Object.assign(new Role(), {
				slug: 'project:custom',
				displayName: 'Old Name',
				systemRole: false,
				scopes: [],
			});
			txManager.findOne.mockResolvedValueOnce(existingRole);
			txManager.save.mockResolvedValueOnce(existingRole);

			const ctx: OperationContext = { trx: new TypeOrmTransaction(txManager) };
			const updated = await roleRepository.updateRole(
				'project:custom',
				{ displayName: 'New Name' },
				ctx,
			);

			expect(transactionRunner.run).toHaveBeenCalledWith(ctx, expect.any(Function));
			expect(entityManager.transaction).not.toHaveBeenCalled();
			expect(txManager.save).toHaveBeenCalledWith(
				expect.objectContaining({ slug: 'project:custom', displayName: 'New Name' }),
			);
			expect(updated.displayName).toBe('New Name');
		});

		it('runs through TransactionRunner with an empty context when ctx is omitted', async () => {
			const existingRole = Object.assign(new Role(), {
				slug: 'project:custom',
				displayName: 'Old Name',
				systemRole: false,
				scopes: [],
			});
			entityManager.findOne.mockResolvedValueOnce(existingRole);
			entityManager.save.mockResolvedValueOnce(existingRole);

			const updated = await roleRepository.updateRole('project:custom', {
				displayName: 'New Name',
			});

			expect(transactionRunner.run).toHaveBeenCalledWith({}, expect.any(Function));
			expect(entityManager.transaction).not.toHaveBeenCalled();
			expect(entityManager.save).toHaveBeenCalledWith(
				expect.objectContaining({ slug: 'project:custom', displayName: 'New Name' }),
			);
			expect(updated.displayName).toBe('New Name');
		});
	});
});
