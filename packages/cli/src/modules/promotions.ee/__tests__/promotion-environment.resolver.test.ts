import type { Project, ProjectRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { PromotionEnvironmentProject } from '../database/entities/promotion-environment-project.entity';
import { PromotionEnvironment } from '../database/entities/promotion-environment.entity';
import { PromotionProvider } from '../database/entities/promotion-provider.entity';
import type { PromotionEnvironmentProjectRepository } from '../database/repositories/promotion-environment-project.repository';
import type { PromotionEnvironmentRepository } from '../database/repositories/promotion-environment.repository';
import { PromotionEnvironmentResolver } from '../promotion-environment.resolver';
import type { PromotionSettingsService } from '../promotion-settings.service';

const makeProvider = (overrides: Partial<PromotionProvider> = {}): PromotionProvider =>
	Object.assign(new PromotionProvider(), {
		id: 'prov-1',
		name: 'Deploy key',
		type: 'git' as const,
		authType: 'token' as const,
		config: { schemaVersion: 1 as const },
		auth: 'encrypted-auth',
		createdAt: new Date('2026-01-01T00:00:00.000Z'),
		updatedAt: new Date('2026-01-01T00:00:00.000Z'),
		...overrides,
	});

const makeEnvironment = (overrides: Partial<PromotionEnvironment> = {}): PromotionEnvironment => {
	const provider = overrides.provider ?? makeProvider();
	return Object.assign(new PromotionEnvironment(), {
		id: 'env-1',
		name: 'Staging',
		providerId: provider.id,
		provider,
		direction: 'apply' as const,
		scope: 'instance' as const,
		remote: { schemaVersion: 1 as const, remoteUrl: 'https://example.com/org/repo.git' },
		settings: { schemaVersion: 1 as const, branchName: 'main' },
		createdAt: new Date('2026-01-01T00:00:00.000Z'),
		updatedAt: new Date('2026-01-01T00:00:00.000Z'),
		...overrides,
	});
};

describe('PromotionEnvironmentResolver', () => {
	const createFixture = () => {
		const environmentRepository = mock<PromotionEnvironmentRepository>();
		const linkRepository = mock<PromotionEnvironmentProjectRepository>();
		const projectRepository = mock<ProjectRepository>();
		const promotionSettings = mock<PromotionSettingsService>();

		projectRepository.findOneBy.mockResolvedValue(mock<Project>({ id: 'proj-1', type: 'team' }));
		promotionSettings.getReviewPolicy.mockResolvedValue('perEnvironment');

		const resolver = new PromotionEnvironmentResolver(
			environmentRepository,
			linkRepository,
			projectRepository,
			promotionSettings,
		);

		return {
			resolver,
			environmentRepository,
			linkRepository,
			projectRepository,
			promotionSettings,
		};
	};

	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('resolveForProject', () => {
		it('uses the linked project environment without falling back to the instance environment', async () => {
			const { resolver, environmentRepository, linkRepository, promotionSettings } =
				createFixture();
			const projectEnv = makeEnvironment({
				id: 'env-project',
				name: 'Team Repo',
				scope: 'projects',
			});
			const link = Object.assign(new PromotionEnvironmentProject(), {
				projectId: 'proj-1',
				direction: 'apply' as const,
				environmentId: projectEnv.id,
				environment: projectEnv,
			});
			promotionSettings.isProjectEnvironmentsEnabled.mockResolvedValueOnce(true);
			linkRepository.findForProject.mockResolvedValueOnce(link);

			const result = await resolver.resolveForProject('proj-1', 'apply');

			expect(result.environmentId).toBe('env-project');
			expect(result.scope).toBe('projects');
			expect(environmentRepository.findInstanceEnvironment).not.toHaveBeenCalled();
		});

		it('falls back to the instance environment when project environments are enabled but the project has no link', async () => {
			const { resolver, environmentRepository, linkRepository, promotionSettings } =
				createFixture();
			const instanceEnv = makeEnvironment({
				id: 'env-instance',
				name: 'Instance Repo',
				scope: 'instance',
			});
			promotionSettings.isProjectEnvironmentsEnabled.mockResolvedValueOnce(true);
			linkRepository.findForProject.mockResolvedValueOnce(null);
			environmentRepository.findInstanceEnvironment.mockResolvedValueOnce(instanceEnv);

			const result = await resolver.resolveForProject('proj-1', 'apply');

			expect(result.environmentId).toBe('env-instance');
			expect(result.scope).toBe('instance');
			expect(environmentRepository.findInstanceEnvironment).toHaveBeenCalledWith('apply', {});
		});

		it('falls back to the instance environment without checking links when project environments are disabled', async () => {
			const { resolver, environmentRepository, linkRepository, promotionSettings } =
				createFixture();
			const instanceEnv = makeEnvironment({
				id: 'env-instance',
				name: 'Instance Repo',
				scope: 'instance',
			});
			promotionSettings.isProjectEnvironmentsEnabled.mockResolvedValueOnce(false);
			environmentRepository.findInstanceEnvironment.mockResolvedValueOnce(instanceEnv);

			const result = await resolver.resolveForProject('proj-1', 'apply');

			expect(result.environmentId).toBe('env-instance');
			expect(linkRepository.findForProject).not.toHaveBeenCalled();
			expect(environmentRepository.findInstanceEnvironment).toHaveBeenCalledWith('apply', {});
		});
	});
});
