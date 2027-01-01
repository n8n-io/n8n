import { Service } from '@n8n/di';
import { DataSource, In, IsNull } from '@n8n/typeorm';

import { CredentialsEntity, type Project, Role, SharedCredentials } from '../entities';
import type { OperationContext } from '../services/transaction';
import { TransactionRunner } from '../services/transaction';
import { chunkIds } from '../utils/chunk-ids';
import { BaseRepository } from './base-repository';

export type CredentialAccessRoles = {
	userId: string;
	projectRoles: string[];
	credentialRoles: string[];
};

@Service()
export class CredentialAccessRepository extends BaseRepository<SharedCredentials> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(SharedCredentials, dataSource.manager, transactionRunner);
	}

	async findRolesForAccessCheck(ctx: OperationContext = {}): Promise<Role[]> {
		return await this.managerFor(ctx).find(Role, { relations: ['scopes'] });
	}

	async findGlobalProjectCredentials(ctx: OperationContext = {}): Promise<CredentialsEntity[]> {
		return await this.managerFor(ctx).find(CredentialsEntity, {
			where: {
				isGlobal: true,
				usageScope: 'project',
				pendingAuthorizationExpiresAt: IsNull(),
			},
			relations: { shared: true },
		});
	}

	async findGlobalProjectCredentialById(
		credentialId: string,
		includeSharedProject: boolean,
		ctx: OperationContext = {},
	): Promise<CredentialsEntity | null> {
		return await this.managerFor(ctx).findOne(CredentialsEntity, {
			where: { id: credentialId, isGlobal: true, usageScope: 'project' },
			relations: includeSharedProject ? { shared: { project: true } } : undefined,
		});
	}

	async findCredentialById(
		credentialId: string,
		options: { includeInstanceCredentials: boolean; includeSharedProject: boolean },
		ctx: OperationContext = {},
	): Promise<CredentialsEntity | null> {
		return await this.managerFor(ctx).findOne(CredentialsEntity, {
			where: {
				id: credentialId,
				usageScope: options.includeInstanceCredentials ? In(['project', 'instance']) : 'project',
			},
			relations: options.includeSharedProject ? { shared: { project: true } } : undefined,
		});
	}

	async findProjectCredentialsByIds(
		credentialIds: string[],
		includeSharedProject: boolean,
		ctx: OperationContext = {},
	): Promise<CredentialsEntity[]> {
		const credentials: CredentialsEntity[] = [];
		const manager = this.managerFor(ctx);
		for (const chunk of chunkIds(credentialIds)) {
			const rows = await manager.find(CredentialsEntity, {
				where: { id: In(chunk), usageScope: 'project' },
				relations: includeSharedProject ? { shared: { project: true } } : undefined,
			});
			credentials.push(...rows);
		}
		return credentials;
	}

	async findInstanceCredentialById(
		credentialId: string,
		ctx: OperationContext = {},
	): Promise<CredentialsEntity | null> {
		return await this.managerFor(ctx).findOneBy(CredentialsEntity, {
			id: credentialId,
			usageScope: 'instance',
		});
	}

	async findProjectCredentialsForUser(
		access: CredentialAccessRoles | null,
		ctx: OperationContext = {},
	): Promise<CredentialsEntity[]> {
		return await this.managerFor(ctx).find(CredentialsEntity, {
			where: {
				isGlobal: false,
				usageScope: 'project',
				pendingAuthorizationExpiresAt: IsNull(),
				...(access
					? {
							shared: {
								role: In(access.credentialRoles),
								project: {
									projectRelations: {
										role: In(access.projectRoles),
										userId: access.userId,
									},
								},
							},
						}
					: {}),
			},
			relations: { shared: true },
		});
	}

	private sharingFilter(access: CredentialAccessRoles | null) {
		if (!access) return {};
		return {
			role: In(access.credentialRoles),
			project: {
				projectRelations: {
					role: In(access.projectRoles),
					userId: access.userId,
				},
			},
		};
	}

	async findProjectCredentialForUser(
		credentialId: string,
		access: CredentialAccessRoles | null,
		ctx: OperationContext = {},
	): Promise<CredentialsEntity | null> {
		const sharedCredential = await this.managerFor(ctx).findOne(SharedCredentials, {
			where: { credentialsId: credentialId, ...this.sharingFilter(access) },
			relations: { credentials: { shared: { project: true } } },
		});

		return sharedCredential?.credentials.usageScope === 'project'
			? sharedCredential.credentials
			: null;
	}

	/** Check read access in the same query that loads the credential and its owner. */
	async findReadableProjectCredentialsByIds(
		credentialIds: string[],
		access: CredentialAccessRoles | null,
		ctx: OperationContext = {},
	): Promise<CredentialsEntity[]> {
		const manager = this.managerFor(ctx);
		const credentials: CredentialsEntity[] = [];
		for (const ids of chunkIds(credentialIds)) {
			const query = manager.createQueryBuilder(CredentialsEntity, 'credential').setFindOptions({
				where: { id: In(ids), usageScope: 'project' },
				relations: { shared: true },
			});
			// A user can read through one project while a different project owns the credential.
			const shared = query
				.subQuery()
				.from(SharedCredentials, 'sharing')
				.select('sharing.credentialsId')
				.setFindOptions({ where: { credentialsId: In(ids), ...this.sharingFilter(access) } })
				.getQuery();
			const rows = await query
				.andWhere(`(credential.isGlobal = :global OR credential.id IN ${shared})`, { global: true })
				.getMany();
			credentials.push(...rows);
		}
		return credentials;
	}

	async findAllProjectCredentialsForUser(
		access: CredentialAccessRoles | null,
		ctx: OperationContext = {},
	) {
		const rows = await this.managerFor(ctx).find(SharedCredentials, {
			where: {
				credentials: { usageScope: 'project' },
				...(access
					? {
							role: In(access.credentialRoles),
							project: {
								projectRelations: {
									role: In(access.projectRoles),
									userId: access.userId,
								},
							},
						}
					: {}),
			},
			relations: { credentials: { shared: { project: true } } },
		});

		return rows.map((row) => ({ ...row.credentials, projectId: row.projectId }));
	}

	async findProjectCredentialIdsForUser(
		credentialIds: string[],
		access: CredentialAccessRoles | null,
		ctx: OperationContext = {},
	): Promise<Set<string>> {
		const result = new Set<string>();
		const manager = this.managerFor(ctx);
		for (const chunk of chunkIds(credentialIds)) {
			const rows = await manager.find(SharedCredentials, {
				select: { credentialsId: true },
				where: {
					credentialsId: In(chunk),
					credentials: { usageScope: 'project' },
					...(access
						? {
								role: In(access.credentialRoles),
								project: {
									projectRelations: {
										role: In(access.projectRoles),
										userId: access.userId,
									},
								},
							}
						: {}),
				},
			});
			for (const row of rows) result.add(row.credentialsId);
		}
		return result;
	}

	/**
	 * The ids among `credentialIds` that are shared with any team project
	 * through one of `credentialRoles`. Answers the access question for a user
	 * who is an implicit member of every team project.
	 */
	async findTeamProjectCredentialIds(
		credentialIds: string[],
		credentialRoles: string[],
		ctx: OperationContext = {},
	): Promise<Set<string>> {
		const result = new Set<string>();
		if (credentialRoles.length === 0) return result;
		const manager = this.managerFor(ctx);
		for (const chunk of chunkIds(credentialIds)) {
			const rows = await manager.find(SharedCredentials, {
				select: { credentialsId: true },
				where: {
					credentialsId: In(chunk),
					credentials: { usageScope: 'project' },
					role: In(credentialRoles),
					project: { type: 'team' },
				},
			});
			for (const row of rows) result.add(row.credentialsId);
		}
		return result;
	}

	async findGlobalProjectCredentialIds(
		credentialIds: string[],
		resolvableOnly: boolean,
		ctx: OperationContext = {},
	): Promise<string[]> {
		const ids: string[] = [];
		const manager = this.managerFor(ctx);
		for (const chunk of chunkIds(credentialIds)) {
			const rows = await manager.find(CredentialsEntity, {
				select: { id: true },
				where: {
					id: In(chunk),
					isGlobal: true,
					usageScope: 'project',
					...(resolvableOnly ? { isResolvable: true } : {}),
				},
			});
			ids.push(...rows.map((row) => row.id));
		}
		return ids;
	}

	async findExistingCredentialIds(
		credentialIds: string[],
		ctx: OperationContext = {},
	): Promise<string[]> {
		const ids: string[] = [];
		const manager = this.managerFor(ctx);
		for (const chunk of chunkIds([...new Set(credentialIds)])) {
			const rows = await manager.find(CredentialsEntity, {
				select: { id: true },
				where: { id: In(chunk) },
			});
			ids.push(...rows.map((row) => row.id));
		}
		return ids;
	}

	async findCredentialNames(
		credentialIds: string[],
		ctx: OperationContext = {},
	): Promise<Array<Pick<CredentialsEntity, 'id' | 'name'>>> {
		const credentials: Array<Pick<CredentialsEntity, 'id' | 'name'>> = [];
		const manager = this.managerFor(ctx);
		for (const chunk of chunkIds([...new Set(credentialIds)])) {
			const rows = await manager.find(CredentialsEntity, {
				select: { id: true, name: true },
				where: { id: In(chunk) },
			});
			credentials.push(...rows);
		}
		return credentials;
	}

	async findOwnerProjectsByCredentialIds(
		credentialIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, Project>> {
		const projects = new Map<string, Project>();
		const manager = this.managerFor(ctx);
		for (const chunk of chunkIds(credentialIds)) {
			const rows = await manager.find(SharedCredentials, {
				where: { credentialsId: In(chunk), role: 'credential:owner' },
				relations: { project: true },
			});
			for (const row of rows) projects.set(row.credentialsId, row.project);
		}
		return projects;
	}

	async findCredentialIdsByUserAndRoles(
		userIds: string[],
		projectRoles: string[],
		credentialRoles: string[],
		ctx: OperationContext = {},
	): Promise<string[]> {
		const rows = await this.managerFor(ctx).find(SharedCredentials, {
			where: {
				role: In(credentialRoles),
				project: {
					projectRelations: {
						userId: In(userIds),
						role: { slug: In(projectRoles) },
					},
				},
			},
		});
		return rows.map((row) => row.credentialsId);
	}
}
