import type { ModuleName } from '@n8n/backend-common';
import { LDAP_FEATURE_NAME, LDAP_DEFAULT_CONFIGURATION } from '@n8n/constants';
import {
	AuthIdentityRepository,
	AuthProviderSyncHistoryRepository,
	GLOBAL_OWNER_ROLE,
	ProjectRelationRepository,
	ProjectRepository,
	SettingsRepository,
	SharedCredentialsRepository,
	SharedWorkflowRepository,
	UserRepository,
} from '@n8n/db';
import { Command } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { z } from 'zod/v3';

import { UM_FIX_INSTRUCTION } from '@/constants';
import { CredentialsService } from '@/credentials/credentials.service';
import { OwnershipTransferService } from '@/services/ownership-transfer/ownership-transfer.service';
import { WorkflowService } from '@/workflows/workflow.service';

import { BaseCommand } from '../base-command';

/** The modules that move their resources when the work of a deleted user goes to another project. */
const MODULES_THAT_TRANSFER_RESOURCES: ModuleName[] = ['knowledge'];

const wrongFlagsError =
	'You must use exactly one of `--userId`, `--projectId` or `--deleteWorkflowsAndCredentials`.';

const flagsSchema = z.object({
	userId: z
		.string()
		.describe(
			'The ID of the user to assign the workflows and credentials owned by the deleted LDAP users to',
		)
		.optional(),
	projectId: z
		.string()
		.describe(
			'The ID of the project to assign the workflows and credentials owned by the deleted LDAP users to',
		)
		.optional(),
	deleteWorkflowsAndCredentials: z
		.boolean()
		.describe(
			'Delete all workflows and credentials owned by the users that were created by the users managed via LDAP.',
		)
		.optional(),
});

@Command({
	name: 'ldap:reset',
	description:
		'Resets the database to the default ldap state.\n\nTHIS DELETES ALL LDAP MANAGED USERS.',
	examples: [
		'--userId=1d64c3d2-85fe-4a83-a649-e446b07b3aae',
		'--projectId=Ox8O54VQrmBrb4qL',
		'--deleteWorkflowsAndCredentials',
	],
	flagsSchema,
})
export class Reset extends BaseCommand<z.infer<typeof flagsSchema>> {
	// Deleting active workflows deregisters their webhooks, whose parameters may be expressions
	override needsExpressionEngine = true;

	async run(): Promise<void> {
		const { flags } = this;
		const numberOfOptions =
			Number(!!flags.userId) +
			Number(!!flags.projectId) +
			Number(!!flags.deleteWorkflowsAndCredentials);

		if (numberOfOptions !== 1) {
			throw new UserError(wrongFlagsError);
		}

		const owner = await this.getOwner();
		const ldapIdentities = await Container.get(AuthIdentityRepository).find({
			where: { providerType: 'ldap' },
			select: ['userId'],
		});
		const personalProjectIds = await Container.get(
			ProjectRelationRepository,
		).getPersonalProjectsForUsers(ldapIdentities.map((i) => i.userId));

		// Migrate all workflows and credentials to another project.
		if (flags.projectId ?? flags.userId) {
			if (flags.userId && ldapIdentities.some((i) => i.userId === flags.userId)) {
				throw new UserError(
					`Can't migrate workflows and credentials to the user with the ID ${flags.userId}. That user was created via LDAP and will be deleted as well.`,
				);
			}

			if (flags.projectId && personalProjectIds.includes(flags.projectId)) {
				throw new UserError(
					`Can't migrate workflows and credentials to the project with the ID ${flags.projectId}. That project is a personal project belonging to a user that was created via LDAP and will be deleted as well.`,
				);
			}

			const project = await this.getProject(flags.userId, flags.projectId);

			// Knowledge reads the plan at start-up, to keep collections on in an Enterprise instance that uses them.
			await this.initLicense();
			// Knowledge registers where collection files are stored, and reuses the S3 and Azure clients from here.
			await this.initBinaryDataService();
			// Knowledge registers its transfer handler, which moves the collections to the other project.
			await this.moduleRegistry.initModules(
				this.instanceSettings.instanceType,
				MODULES_THAT_TRANSFER_RESOURCES,
			);

			await Container.get(OwnershipTransferService).transferAllResources(
				personalProjectIds,
				project.id,
			);
		}

		const [ownedWorkflowIds, ownedCredentials] = await Promise.all([
			Container.get(SharedWorkflowRepository).findOwnedWorkflowIdsByProjects(personalProjectIds),
			Container.get(SharedCredentialsRepository).findOwnedCredentialsByProjects(personalProjectIds),
		]);

		for (const workflowId of ownedWorkflowIds) {
			await Container.get(WorkflowService).delete(owner, workflowId, true);
		}

		for (const credential of ownedCredentials) {
			await Container.get(CredentialsService).delete(owner, credential.id);
		}

		// Clean up module-owned resources (e.g. data tables with their physical
		// user tables) before the projects are removed, so they are not orphaned
		// by the FK cascade. After a transfer this is a no-op.
		await Container.get(OwnershipTransferService).deleteModuleOwnedResources(personalProjectIds);

		await Container.get(AuthProviderSyncHistoryRepository).delete({ providerType: 'ldap' });
		await Container.get(AuthIdentityRepository).delete({ providerType: 'ldap' });
		await Container.get(UserRepository).deleteMany(ldapIdentities.map((i) => i.userId));
		await Container.get(ProjectRepository).deleteByIds(personalProjectIds);
		await Container.get(SettingsRepository).delete({ key: LDAP_FEATURE_NAME });
		await Container.get(SettingsRepository).insert({
			key: LDAP_FEATURE_NAME,
			value: JSON.stringify(LDAP_DEFAULT_CONFIGURATION),
			loadOnStartup: true,
		});

		this.logger.info('Successfully reset the database to default ldap state.');
	}

	async getProject(userId?: string, projectId?: string) {
		if (projectId) {
			const project = await Container.get(ProjectRepository).findOneBy({ id: projectId });

			if (project === null) {
				throw new UserError(`Could not find the project with the ID ${projectId}.`);
			}

			return project;
		}

		if (userId) {
			const project = await Container.get(ProjectRepository).getPersonalProjectForUser(userId);

			if (project === null) {
				throw new UserError(
					`Could not find the user with the ID ${userId} or their personalProject.`,
				);
			}

			return project;
		}

		throw new UserError(wrongFlagsError);
	}

	async catch(error: Error): Promise<void> {
		this.logger.error('Error resetting database. See log messages for details.');
		this.logger.error(error.message);
	}

	private async getOwner() {
		const owner = await Container.get(UserRepository).findOne({
			where: { role: { slug: GLOBAL_OWNER_ROLE.slug } },
			relations: ['role'],
		});
		if (!owner) {
			throw new UserError(`Failed to find owner. ${UM_FIX_INSTRUCTION}`);
		}

		return owner;
	}
}
