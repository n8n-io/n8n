import type { UsersListFilterDto } from '@n8n/api-types';
import { Service } from '@n8n/di';
import { PROJECT_OWNER_ROLE_SLUG, PROJECT_VIEWER_ROLE_SLUG } from '@n8n/permissions';
import type { DeepPartial, EntityManager, Repository } from '@n8n/typeorm';
import { DataSource, In, IsNull, Not } from '@n8n/typeorm';
import { UnexpectedError } from '@n8n/errors';
import type { IUserSettings } from 'n8n-workflow';

import { BaseRepository } from './base-repository';
import {
	eligibleAccountsWhere,
	type EligibleAccountsQuery,
	UserRepository,
} from './user.repository';
import { GLOBAL_OWNER_ROLE } from '../constants';
import { Person, Project, ProjectRelation, type User } from '../entities';
import type { IPersonalizationSurveyAnswers } from '../entities/types-db';
import { type OperationContext, TransactionRunner } from '../services/transaction';
import { isUniqueConstraintError } from '../utils/is-unique-constraint-error';

/** The `User` collection that the cloud hooks receive. */
export type CloudHooksPeople = Repository<Person>;

class PersonTable extends BaseRepository<Person> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(Person, dataSource.manager, transactionRunner);
	}

	override managerFor(ctx: OperationContext) {
		return super.managerFor(ctx);
	}
}

@Service()
export class PersonRepository {
	private readonly table: PersonTable;

	constructor(
		dataSource: DataSource,
		transactionRunner: TransactionRunner,
		private readonly userRepository: UserRepository,
	) {
		this.table = new PersonTable(dataSource, transactionRunner);
	}

	/** One page of the users list and its total count, limited to persons. */
	async listUsers(
		listQueryOptions: UsersListFilterDto,
		roleSlugs?: string[],
	): Promise<{ users: User[]; count: number }> {
		const [users, count] = await this.userRepository
			.buildUserQuery(listQueryOptions, roleSlugs, 'person')
			.getManyAndCount();
		return { users, count };
	}

	/** The status counts of the users list, limited to persons. */
	async countUserListStatuses(filter: UsersListFilterDto['filter'], roleSlugs?: string[]) {
		return await this.userRepository.countUsersListStatuses(filter, roleSlugs, 'person');
	}

	async findById(id: string, ctx: OperationContext = {}): Promise<Person | null> {
		return await this.table.managerFor(ctx).findOneBy(Person, { id });
	}

	async findByIdWithRole(id: string, ctx: OperationContext = {}): Promise<Person | null> {
		return await this.table.managerFor(ctx).findOne(Person, { where: { id }, relations: ['role'] });
	}

	/** With the role and the auth identities, which login and SSO checks read. */
	async findByIdWithAuthIdentities(id: string): Promise<Person | null> {
		return await this.table.findOne({ where: { id }, relations: ['authIdentities', 'role'] });
	}

	async findByEmail(email: string): Promise<Person | null> {
		return await this.table.findOneBy({ email });
	}

	async findByEmailWithRole(email: string): Promise<Person | null> {
		return await this.table.findOne({ where: { email }, relations: ['role'] });
	}

	/** Only the columns that the invite and LDAP sync checks read. */
	async findManyByEmail(emails: string[]): Promise<Person[]> {
		return await this.table.find({
			where: { email: In(emails) },
			select: ['email', 'password', 'id'],
		});
	}

	/**
	 * True when a claimed instance owner exists. A claimed owner has logged in
	 * (`lastActiveAt` is set) or has a password. Some setup paths set a password
	 * before the first login, so the password check is required. The unclaimed
	 * "shell" owner that first boot creates matches neither condition.
	 */
	async hasClaimedInstanceOwner(): Promise<boolean> {
		return await this.table.exists({
			where: [
				{ role: { slug: GLOBAL_OWNER_ROLE.slug }, lastActiveAt: Not(IsNull()) },
				{ role: { slug: GLOBAL_OWNER_ROLE.slug }, password: Not(IsNull()) },
			],
			relations: ['role'],
		});
	}

	/** Creates a person and their personal project. */
	async createPersonWithProject(
		person: DeepPartial<Person>,
		transactionManager?: EntityManager,
	): Promise<{ user: Person; project: Project }> {
		const createInner = async (entityManager: EntityManager) => {
			const newPerson = entityManager.create(Person, person);
			const savedPerson = await entityManager.save<Person>(newPerson);
			const personWithRole = await entityManager.findOne(Person, {
				where: { id: savedPerson.id },
				relations: ['role'],
			});
			if (!personWithRole) throw new UnexpectedError('Failed to create user!');
			const savedProject = await entityManager.save<Project>(
				entityManager.create(Project, {
					type: 'personal',
					name: personWithRole.createPersonalProjectName(),
					creatorId: savedPerson.id,
				}),
			);

			await entityManager.save<ProjectRelation>(
				entityManager.create(ProjectRelation, {
					projectId: savedProject.id,
					userId: savedPerson.id,
					role: {
						slug:
							personWithRole.role.slug !== 'global:chatUser'
								? PROJECT_OWNER_ROLE_SLUG
								: PROJECT_VIEWER_ROLE_SLUG,
					},
				}),
			);

			return { user: personWithRole, project: savedProject };
		};
		if (transactionManager) {
			return await createInner(transactionManager);
		}
		// TODO: use a transactions
		// This is blocked by TypeORM having concurrency issues with transactions
		return await createInner(this.table.manager);
	}

	/** With the role and the auth identities, which login and SSO checks read. */
	async findByEmailWithAuthIdentities(email: string): Promise<Person | null> {
		return await this.table.findOne({ where: { email }, relations: ['authIdentities', 'role'] });
	}

	/** A person who has set a password, so who has accepted their invite. */
	async findSetUpByEmail(email: string): Promise<Person | null> {
		return await this.table.findOne({
			where: { email, password: Not(IsNull()) },
			relations: ['authIdentities', 'role'],
		});
	}

	async findByLdapId(ldapId: string): Promise<Person | null> {
		return await this.table.findOne({
			where: { authIdentities: { providerId: ldapId, providerType: 'ldap' } },
			relations: { role: true },
		});
	}

	/** The id and email of each person in `ids` who has accepted their invite. */
	async getEmailsByIds(ids: string[]): Promise<Array<Pick<Person, 'id' | 'email'>>> {
		return await this.table.find({
			select: ['id', 'email'],
			where: { id: In(ids), password: Not(IsNull()) },
		});
	}

	/**
	 * Enabled people whose global or project role is in the given slug sets, such
	 * as the people who can review a workflow. Loads `role` and `authIdentities`
	 * because `isPending` needs both.
	 */
	async findEligibleByProjectOrGlobalRoles(query: EligibleAccountsQuery): Promise<Person[]> {
		const where = eligibleAccountsWhere(query);
		if (!where) return [];

		return await this.table.find({ where, relations: { role: true, authIdentities: true } });
	}

	async countWithMfaEnabled(): Promise<number> {
		return await this.table.count({ where: { mfaEnabled: true } });
	}

	async save(person: Person, ctx: OperationContext = {}): Promise<Person> {
		return await this.table.managerFor(ctx).save(Person, person);
	}

	/** The survey has changed versions, so a newer answer set may lack older fields. */
	async saveSurveyAnswers(
		id: string,
		answers: Partial<IPersonalizationSurveyAnswers>,
	): Promise<void> {
		await this.table.update({ id }, { personalizationAnswers: answers });
	}

	async disableMfa(id: string): Promise<void> {
		await this.table.update({ id }, { mfaEnabled: false, mfaSecret: null, mfaRecoveryCodes: [] });
	}

	/**
	 * Change a person's email only if it still equals `oldEmail`. Returns `'stale'`
	 * when the email changed concurrently and `'email-taken'` when another account
	 * already owns `newEmail`, so the caller can reject the request.
	 * Uses `save` (not `update`) so the personal-project rename subscriber fires.
	 */
	async changeEmail(
		id: string,
		oldEmail: string,
		newEmail: string,
	): Promise<'changed' | 'stale' | 'email-taken'> {
		return await this.table.manager.transaction(async (trx) => {
			const person = await trx.findOne(Person, {
				where: { id },
				// Serialize concurrent changes on Postgres; SQLite serializes writes.
				...(trx.connection.options.type === 'postgres'
					? { lock: { mode: 'pessimistic_write' as const } }
					: {}),
			});
			if (person?.email !== oldEmail) return 'stale';
			person.email = newEmail;
			try {
				await trx.save(Person, person);
			} catch (error) {
				// Another account took `newEmail` between the caller's check and this save.
				if (isUniqueConstraintError(error)) return 'email-taken';
				throw error;
			}
			return 'changed';
		});
	}

	async findManyByIds(ids: string[]): Promise<Person[]> {
		return await this.table.find({ where: { id: In(ids) }, order: { id: 'ASC' } });
	}

	async findAnalyticsUserId(personId: string): Promise<string | null> {
		const person = await this.table.findOne({
			where: { id: personId },
			select: ['id', 'analyticsUserId'],
		});
		return person?.analyticsUserId ?? null;
	}

	/**
	 * Stores the id only when the person has none, and returns the stored value.
	 * The database accepts one write. A concurrent process reads that value
	 * instead of its own.
	 */
	async setAnalyticsUserIdIfUnset(
		personId: string,
		analyticsUserId: string,
	): Promise<string | null> {
		await this.table.update({ id: personId, analyticsUserId: IsNull() }, { analyticsUserId });
		return await this.findAnalyticsUserId(personId);
	}

	/**
	 * Replaces the stored id with the one that the dashboard decides. Returns
	 * `'taken'` when another person holds the id.
	 */
	async replaceAnalyticsUserId(
		personId: string,
		analyticsUserId: string,
	): Promise<'replaced' | 'taken'> {
		try {
			await this.table.update({ id: personId }, { analyticsUserId });
			return 'replaced';
		} catch (error) {
			if (isUniqueConstraintError(error)) return 'taken';
			throw error;
		}
	}

	/** The persons that have an email but no analytics user id yet, for the startup backfill. */
	async findWithoutAnalyticsUserId(): Promise<Array<Pick<Person, 'id' | 'email'>>> {
		return await this.table.find({
			select: ['id', 'email'],
			where: { analyticsUserId: IsNull(), email: Not(IsNull()) },
			order: { createdAt: 'ASC' },
		});
	}

	/** Records when the dashboard last decided the analytics user id, in the user settings. */
	async recordAnalyticsUserIdCheck(
		personId: string,
		check: NonNullable<IUserSettings['analyticsUserIdCheck']>,
	): Promise<void> {
		const person = await this.table.findOne({
			where: { id: personId },
			select: ['id', 'settings'],
		});
		if (!person) return;
		await this.table.update(
			{ id: personId },
			{ settings: { ...person.settings, analyticsUserIdCheck: check } },
		);
	}

	/** The creation time of the oldest person, which approximates the creation time of the instance. */
	async findOldestCreatedAt(): Promise<Date | null> {
		const [oldest] = await this.table.find({
			select: ['id', 'createdAt'],
			order: { createdAt: 'ASC' },
			take: 1,
		});
		return oldest?.createdAt ?? null;
	}

	/**
	 * The full TypeORM repository behind the `User` collection that the cloud
	 * hooks receive. The hooks call `find`, `count` and `save` on it directly, so
	 * named methods cannot replace it. Do not use it for anything else.
	 */
	forCloudHooks(): CloudHooksPeople {
		return this.table;
	}
}
