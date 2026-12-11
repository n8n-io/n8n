import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { v7 as uuidv7 } from 'uuid';

import { PromotionProvider } from '../database/entities/promotion-provider.entity';
import { PromotionEnvironmentProjectRepository } from '../database/repositories/promotion-environment-project.repository';
import { PromotionEnvironmentRepository } from '../database/repositories/promotion-environment.repository';
import { createProjectEnvironment, insertTokenProvider } from './utils/promotion-fixtures';

let linkRepository: PromotionEnvironmentProjectRepository;

beforeAll(async () => {
	await testModules.loadModules(['promotions']);
	await testDb.init();
	linkRepository = Container.get(PromotionEnvironmentProjectRepository);
});

afterAll(async () => {
	await testDb.terminate();
});

beforeEach(async () => {
	await linkRepository.delete({});
	await Container.get(PromotionEnvironmentRepository).delete({});
	await Container.get(DataSource).getRepository(PromotionProvider).delete({});
});

async function promoteEnvironment(name: string) {
	const provider = await insertTokenProvider({ name });
	return await createProjectEnvironment({
		providerId: provider.id,
		remoteUrl: `https://example.com/${name}.git`,
		direction: 'promote',
	});
}

describe('linkProject', () => {
	it('reports whether the link is new', async () => {
		const project = await createTeamProject('Orders');
		const first = await promoteEnvironment('first');

		const links = [
			await linkRepository.linkProject(project.id, first.id, 'promote'),
			await linkRepository.linkProject(project.id, first.id, 'promote'),
		];

		expect(links.map((result) => result?.created)).toEqual([true, false]);
		expect(await linkRepository.findProjectIdsByEnvironment(first.id)).toEqual([project.id]);
	});

	it('returns nothing when the environment no longer exists', async () => {
		const project = await createTeamProject('Orders');

		expect(await linkRepository.linkProject(project.id, uuidv7(), 'promote')).toBeNull();
	});
});
