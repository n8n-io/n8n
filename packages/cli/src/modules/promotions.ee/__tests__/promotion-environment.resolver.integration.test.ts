import { onTestFinished } from 'vitest';
import type { PromotionDirection, PromotionEnvironmentSettings } from '@n8n/api-types';
import {
	createTeamProject,
	getPersonalProject,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { ProjectRepository, SettingsRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { BadRequestError } from '@n8n/errors';
import { createOwner } from '@test-integration/db/users';

import { PromotionEnvironment } from '../database/entities/promotion-environment.entity';
import { PromotionProvider } from '../database/entities/promotion-provider.entity';
import { PromotionEnvironmentProjectRepository } from '../database/repositories/promotion-environment-project.repository';
import { PromotionEnvironmentRepository } from '../database/repositories/promotion-environment.repository';
import { PromotionProviderRepository } from '../database/repositories/promotion-provider.repository';
import { PromotionEnvironmentResolver } from '../promotion-environment.resolver';
import { PromotionSettingsService } from '../promotion-settings.service';

let providerRepository: PromotionProviderRepository;
let environmentRepository: PromotionEnvironmentRepository;
let linkRepository: PromotionEnvironmentProjectRepository;
let resolver: PromotionEnvironmentResolver;
let owner: User;

const APPLY_SETTINGS = { schemaVersion: 1, branchName: 'dev' } as const;
const PROMOTE_SETTINGS = {
	schemaVersion: 1,
	baseBranchName: 'staging',
	createBranchOnPromotion: false,
} as const;

beforeAll(async () => {
	await testModules.loadModules(['promotions']);
	await testDb.init();

	providerRepository = Container.get(PromotionProviderRepository);
	environmentRepository = Container.get(PromotionEnvironmentRepository);
	linkRepository = Container.get(PromotionEnvironmentProjectRepository);
	resolver = new PromotionEnvironmentResolver(
		environmentRepository,
		linkRepository,
		Container.get(ProjectRepository),
		Container.get(PromotionSettingsService),
	);
});

afterAll(async () => {
	await testDb.terminate();
});

beforeEach(async () => {
	// Delete children before parents to satisfy the foreign keys.
	await linkRepository.delete({});
	await Container.get(DataSource).getRepository(PromotionEnvironment).delete({});
	await Container.get(DataSource).getRepository(PromotionProvider).delete({});
	await testDb.truncate(['SharedWorkflow', 'ProjectRelation', 'Project']);
	await Container.get(SettingsRepository).delete({ key: 'promotions.projectEnvironments' });
	await Container.get(SettingsRepository).delete({ key: 'promotions.reviewsEnabled' });
	await Container.get(SettingsRepository).delete({ key: 'promotions.requireApproval' });
	owner = await createOwner();
});

async function createEnvironment(options: {
	name: string;
	scope: 'instance' | 'projects';
	direction?: PromotionDirection;
	settings?: PromotionEnvironmentSettings;
	providerType?: 'git' | 'gitlab';
}) {
	const direction = options.direction ?? 'apply';
	const providerType = options.providerType ?? 'git';
	const provider = await providerRepository.insertProvider(
		{
			name: options.name,
			type: providerType,
			authType: 'token',
			config:
				providerType === 'gitlab'
					? { schemaVersion: 1, baseUrl: 'https://example.com' }
					: { schemaVersion: 1 },
			auth: `encrypted-${options.name}`,
		},
		{},
	);
	const environment = await environmentRepository.insertEnvironment(
		{
			name: options.name,
			scope: options.scope,
			providerId: provider.id,
			remote: { schemaVersion: 1, remoteUrl: `https://example.com/org/${options.name}.git` },
			direction,
			settings: options.settings ?? (direction === 'apply' ? APPLY_SETTINGS : PROMOTE_SETTINGS),
		},
		{},
	);
	return { environment, provider };
}

describe('PromotionEnvironmentResolver', () => {
	describe('resolveForEnvironment', () => {
		it('returns everything an operation needs in one snapshot', async () => {
			const { environment, provider } = await createEnvironment({
				name: 'instanceRepo',
				scope: 'instance',
			});

			const input = await resolver.resolveForEnvironment(environment.id, 'apply');

			// The remote and the credentials come from the same read, so a concurrent
			// edit cannot pair old credentials with a new remote.
			expect(input).toMatchObject({
				environmentId: environment.id,
				scope: 'instance',
				providerId: provider.id,
				providerType: 'git',
				authType: 'token',
				encryptedAuth: 'encrypted-instanceRepo',
				remote: { remoteUrl: 'https://example.com/org/instanceRepo.git' },
				config: { direction: 'apply', settings: APPLY_SETTINGS },
			});
		});

		it('rejects stored settings this version cannot read, before any Git work', async () => {
			const { environment } = await createEnvironment({
				name: 'instanceRepo',
				scope: 'instance',
				settings: {
					schemaVersion: 2,
					branchName: 'dev',
				} as unknown as PromotionEnvironmentSettings,
			});

			await expect(resolver.resolveForEnvironment(environment.id, 'apply')).rejects.toThrow(
				BadRequestError,
			);
		});

		it.each([
			{
				provider: 'gitlab',
				reviewsEnabled: true,
				requireApproval: 'whenConfigured',
				own: true,
				expected: true,
			},
			{
				provider: 'gitlab',
				reviewsEnabled: true,
				requireApproval: 'whenConfigured',
				own: false,
				expected: false,
			},
			{
				provider: 'gitlab',
				reviewsEnabled: true,
				requireApproval: 'alwaysRequired',
				own: false,
				expected: true,
			},
			{
				provider: 'git',
				reviewsEnabled: true,
				requireApproval: 'alwaysRequired',
				own: false,
				expected: false,
			},
			{
				provider: 'git',
				reviewsEnabled: true,
				requireApproval: 'alwaysRequired',
				own: true,
				expected: false,
			},
			{
				provider: 'git',
				reviewsEnabled: true,
				requireApproval: 'whenConfigured',
				own: true,
				expected: false,
			},
			{
				provider: 'gitlab',
				reviewsEnabled: false,
				requireApproval: 'alwaysRequired',
				own: true,
				expected: false,
			},
		] as const)(
			'applies the review policy to a Promote environment ($provider, reviews on: $reviewsEnabled, approval: $requireApproval, environment: $own)',
			async ({ provider, reviewsEnabled, requireApproval, own, expected }) => {
				const { environment } = await createEnvironment({
					name: 'instancePromote',
					scope: 'instance',
					direction: 'promote',
					providerType: provider,
					settings: { ...PROMOTE_SETTINGS, createBranchOnPromotion: own },
				});
				await Container.get(PromotionSettingsService).update(owner, {
					reviewsEnabled,
					requireApproval,
				});

				const input = await resolver.resolveForEnvironment(environment.id, 'promote');

				expect(input.config).toMatchObject({
					direction: 'promote',
					settings: { createBranchOnPromotion: expected },
				});
			},
		);
	});

	describe('resolveForProject', () => {
		beforeEach(async () => {
			vi.stubEnv('N8N_PROMOTIONS_PROJECT_ENVIRONMENTS_ENABLED', 'true');
			await Container.get(PromotionSettingsService).update(owner, { projectEnvironments: true });
		});

		afterEach(() => {
			vi.unstubAllEnvs();
		});

		it('uses the linked environment only while project environments are enabled', async () => {
			const { environment: instance } = await createEnvironment({
				name: 'instanceRepo',
				scope: 'instance',
			});
			const { environment: projectEnvironment } = await createEnvironment({
				name: 'teamRepo',
				scope: 'projects',
			});
			const project = await createTeamProject('Orders', owner);
			await linkRepository.linkProject(project.id, projectEnvironment.id, 'apply');

			const input = await resolver.resolveForProject(project.id, 'apply');

			expect(input).toMatchObject({ environmentId: projectEnvironment.id, scope: 'projects' });

			vi.stubEnv('N8N_PROMOTIONS_PROJECT_ENVIRONMENTS_ENABLED', 'false');
			await expect(resolver.resolveForProject(project.id, 'apply')).resolves.toMatchObject({
				environmentId: instance.id,
				scope: 'instance',
			});
		});

		it('falls back to the instance environment for a direction the project has no environment for', async () => {
			const { environment: instanceApply } = await createEnvironment({
				name: 'instanceRepo',
				scope: 'instance',
			});
			const { environment: projectPromote } = await createEnvironment({
				name: 'teamRepo',
				scope: 'projects',
				direction: 'promote',
			});
			const project = await createTeamProject('Orders', owner);
			await linkRepository.linkProject(project.id, projectPromote.id, 'promote');

			const input = await resolver.resolveForProject(project.id, 'apply');

			expect(input.environmentId).toBe(instanceApply.id);
		});

		it('rejects a personal project', async () => {
			await createEnvironment({ name: 'instanceRepo', scope: 'instance' });
			const personalProject = await getPersonalProject(owner);

			await expect(resolver.resolveForProject(personalProject.id, 'apply')).rejects.toThrow(
				BadRequestError,
			);
		});
	});

	describe('findInstanceEnvironmentProjectIds', () => {
		it.each([{ enabled: false }, { enabled: true }])(
			'leaves out the projects with their own Promote environment only while project environments are on (on: $enabled)',
			async ({ enabled }) => {
				const { environment: projectPromote } = await createEnvironment({
					name: 'teamPromote',
					scope: 'projects',
					direction: 'promote',
				});
				const { environment: projectApply } = await createEnvironment({
					name: 'teamApply',
					scope: 'projects',
				});
				const promoteLinked = await createTeamProject('Orders', owner);
				const applyLinked = await createTeamProject('Billing', owner);
				await linkRepository.linkProject(promoteLinked.id, projectPromote.id, 'promote');
				await linkRepository.linkProject(applyLinked.id, projectApply.id, 'apply');
				vi.stubEnv('N8N_PROMOTIONS_PROJECT_ENVIRONMENTS_ENABLED', 'true');
				onTestFinished(() => {
					vi.unstubAllEnvs();
				});
				await Container.get(PromotionSettingsService).update(owner, {
					projectEnvironments: enabled,
				});

				const covered = await resolver.findInstanceEnvironmentProjectIds('promote');

				const expected = enabled ? [applyLinked.id] : [promoteLinked.id, applyLinked.id];
				expect(covered).toEqual(expected.sort());
			},
		);
	});
});
