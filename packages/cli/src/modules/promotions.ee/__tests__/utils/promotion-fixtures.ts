import {
	promotionProviderTypeCapabilities,
	type PromotePackageResultDto,
	type PromotedResult,
	type PromotionDirection,
	type PromotionGitHostConfig,
	type PromotionProviderConfig,
} from '@n8n/api-types';
import { linkUserToProject } from '@n8n/backend-test-utils';
import { ProjectRepository, type Project, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { Cipher } from 'n8n-core';
import { rm } from 'node:fs/promises';
import { onTestFinished } from 'vitest';

import { N8nPackagesService } from '@/modules/n8n-packages/n8n-packages.service';
import { createMember } from '@test-integration/db/users';

import { PromotionEnvironmentRepository } from '../../database/repositories/promotion-environment.repository';
import { PromotionProviderRepository } from '../../database/repositories/promotion-provider.repository';
import { instancePromotionExportRequest } from '../../instance-package';
import { PromotionCredentialSelectionService } from '../../promotion-credential-selection.service';
import { PromotionSettingsService } from '../../promotion-settings.service';

export async function createPromotingProjectAdmin(owner: User, project: Project) {
	const settings = Container.get(PromotionSettingsService);
	onTestFinished(async () => {
		await settings.update(owner, { whoCanPromote: 'instanceAdmins' });
	});
	await settings.update(owner, { whoCanPromote: 'projectAdmins' });
	const projectAdmin = await createMember();
	await linkUserToProject(projectAdmin, project, 'project:admin');
	return projectAdmin;
}

/** Stores a token provider as the providers API does, without the checks against the host. */
export async function insertTokenProvider({
	name,
	type = 'git',
	config = { schemaVersion: 1 },
	username = 'test',
	password = 'test',
}: {
	name: string;
	username?: string;
	password?: string;
} & (
	| { type?: 'git'; config?: PromotionProviderConfig }
	| { type: 'gitlab'; config: PromotionGitHostConfig }
)) {
	const credentials = {
		schemaVersion: 1,
		username: promotionProviderTypeCapabilities[type].tokenUsername ?? username,
		password,
	};
	return await Container.get(PromotionProviderRepository).insertProvider(
		{
			name,
			type,
			authType: 'token',
			config,
			auth: await Container.get(Cipher).encryptV2(JSON.stringify(credentials)),
		},
		{},
	);
}

/** Stores a project-scope environment that team projects can link to. */
export async function createProjectEnvironment({
	providerId,
	remoteUrl,
	direction,
}: {
	providerId: string;
	remoteUrl: string;
	direction: PromotionDirection;
}) {
	return await Container.get(PromotionEnvironmentRepository).insertEnvironment({
		name: `Team ${direction}`,
		scope: 'projects',
		providerId,
		remote: { schemaVersion: 1, remoteUrl },
		...(direction === 'promote'
			? {
					direction,
					settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: false },
				}
			: { direction, settings: { schemaVersion: 1, branchName: 'main' } }),
	});
}

/**
 * Writes the package that an instance Promote exports, without the Git work of Promote. By
 * default it holds every team project.
 */
export async function writeInstancePromotionPackage(
	user: User,
	targetDir: string,
	projectIds?: string[],
) {
	await rm(targetDir, { recursive: true, force: true });
	projectIds ??= await Container.get(ProjectRepository).findTeamProjectIds();
	await Container.get(N8nPackagesService).exportPackageToDirectory(
		instancePromotionExportRequest({
			user,
			projectIds,
			credentialIds: await Container.get(
				PromotionCredentialSelectionService,
			).findSelectableIdsInProjects(user, projectIds),
		}),
		{ targetDir },
	);
}

/** Fails the test unless the selective promote pushed. Narrows the result to its pushed shape. */
export function expectPushed(result: PromotePackageResultDto): asserts result is PromotedResult {
	if (result.status !== 'promoted') throw new Error(`Expected a push, got "${result.status}"`);
}
