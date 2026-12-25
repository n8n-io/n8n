import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { EventService, PostHogClient, Publisher } from '@n8n/backend-services';
import { createTeamProject, mockInstance, testModules } from '@n8n/backend-test-utils';
import { InstanceSettingsLoaderConfig } from '@n8n/config';
import { Settings, SettingsRepository, type Project, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { createAgent } from '@test-integration/db/agents';

import { KnowledgeCollectionsSettingsService } from '@/modules/knowledge/collections/knowledge-collections-settings.service';
import { AgentKnowledgeDependency, KnowledgeCollection } from '@/modules/knowledge/entities';
import { KnowledgeAvailabilityService } from '@/modules/knowledge/knowledge-availability.service';
import { KnowledgeConfig } from '@/modules/knowledge/knowledge.config';

import { createMember, createOwner } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import { setupTestServer } from '../shared/utils';

const SETTINGS_KEY = 'knowledge.collections.enabled';

beforeAll(async () => {
	await testModules.loadModules(['knowledge', 'agents']);
});

describe('Collections switch', () => {
	const server = setupTestServer({ endpointGroups: ['ai'] });
	mockInstance(PostHogClient);
	const publisher = mockInstance(Publisher);
	const loaderConfig = Container.get(InstanceSettingsLoaderConfig);
	const settingsService = () => Container.get(KnowledgeCollectionsSettingsService);
	const moduleSettings = () => Container.get(ModuleRegistry).settings.get('knowledge');
	const savedValue = async () =>
		(await Container.get(SettingsRepository).findByKey(SETTINGS_KEY))?.value;

	let project: Project;

	async function insertCollection() {
		const { manager } = Container.get(DataSource);
		await manager.save(
			manager.create(KnowledgeCollection, {
				name: 'Playbook',
				slug: 'playbook',
				kind: 'shared',
				projectId: project.id,
			}),
		);
	}
	let owner: SuperAgentTest;
	let member: SuperAgentTest;

	beforeAll(async () => {
		const ownerUser: User = await createOwner();
		project = await createTeamProject('Docs', ownerUser);
		owner = server.authAgentFor(ownerUser);
		member = server.authAgentFor(await createMember());
	});

	beforeEach(async () => {
		Container.get(KnowledgeConfig).collectionsEnabled = true;
		loaderConfig.knowledgeCollectionsManagedByEnv = false;
		await Container.get(DataSource).manager.delete(KnowledgeCollection, {});
		await Container.get(DataSource).manager.delete(Settings, { key: SETTINGS_KEY });
		await Container.get(ModuleRegistry).refreshModuleSettings('knowledge');
		publisher.publishCommand.mockClear();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	afterAll(() => {
		loaderConfig.knowledgeCollectionsManagedByEnv = false;
	});

	it('lets an owner turn collections off on every main, and keeps the collections', async () => {
		await owner
			.post(`/projects/${project.id}/knowledge/collections`)
			.send({ name: 'Playbook', description: 'How we handle returns' })
			.expect(200);

		const response = await owner
			.put('/knowledge/collections/settings')
			.send({ enabled: false })
			.expect(200);

		expect(response.body.data).toEqual({ enabled: false });
		expect(moduleSettings()).toMatchObject({ collectionsSwitchEnabled: false });
		expect(publisher.publishCommand).toHaveBeenCalledWith({
			command: 'reload-knowledge-collections-settings',
		});
		expect(await Container.get(KnowledgeAvailabilityService).isCollectionsEnabled()).toBe(false);
		await owner.get(`/projects/${project.id}/knowledge/collections`).expect(404);
		expect(await Container.get(DataSource).manager.count(KnowledgeCollection)).toBe(1);

		await owner.put('/knowledge/collections/settings').send({ enabled: true }).expect(200);

		const list = await owner.get(`/projects/${project.id}/knowledge/collections`).expect(200);
		expect(list.body.data).toHaveLength(1);
	});

	it('tells the agents module which agents use a collection', async () => {
		const { manager } = Container.get(DataSource);
		const agent = await createAgent({ projectId: project.id });
		for (const name of ['Playbook', 'Handbook']) {
			const collection = await manager.save(
				manager.create(KnowledgeCollection, {
					name,
					slug: name.toLowerCase(),
					kind: 'shared',
					projectId: project.id,
				}),
			);
			await manager.insert(AgentKnowledgeDependency, {
				agentId: agent.id,
				knowledgeCollectionId: collection.id,
			});
		}
		const emit = vi.spyOn(Container.get(EventService), 'emit');

		await owner.put('/knowledge/collections/settings').send({ enabled: false }).expect(200);

		expect(emit).toHaveBeenCalledWith('knowledge-collections-switch-changed', {
			enabled: false,
			agentIds: [agent.id],
		});
	});

	it('refuses a member', async () => {
		await member.put('/knowledge/collections/settings').send({ enabled: false }).expect(403);

		expect(await settingsService().isEnabled()).toBe(true);
	});

	it('refuses a change while env manages the switch', async () => {
		loaderConfig.knowledgeCollectionsManagedByEnv = true;

		await owner.put('/knowledge/collections/settings').send({ enabled: false }).expect(403);

		expect(await settingsService().isEnabled()).toBe(true);
		expect(publisher.publishCommand).not.toHaveBeenCalled();
		await Container.get(ModuleRegistry).refreshModuleSettings('knowledge');
		expect(moduleSettings()).toMatchObject({
			collectionsSwitchEnabled: true,
			collectionsManagedByEnv: true,
		});
	});

	it('turns collections off when env manages the switch and the variable is false', async () => {
		await Container.get(SettingsRepository).upsertByKey(SETTINGS_KEY, 'true', true, {});
		loaderConfig.knowledgeCollectionsManagedByEnv = true;
		Container.get(KnowledgeConfig).collectionsEnabled = false;

		expect(await settingsService().isEnabled()).toBe(false);
		expect(await Container.get(KnowledgeAvailabilityService).isCollectionsEnabled()).toBe(false);
	});

	it('reloads the module settings on a reload command', async () => {
		await Container.get(SettingsRepository).upsertByKey(SETTINGS_KEY, 'false', true, {});

		await settingsService().reloadSettings();

		expect(moduleSettings()).toMatchObject({ collectionsSwitchEnabled: false });
	});

	it('is on by default outside the enterprise plan', async () => {
		vi.spyOn(Container.get(LicenseState), 'isEnterprisePlan').mockReturnValue(false);

		expect(await settingsService().isEnabled()).toBe(true);
	});

	it('stays on after a move to the enterprise plan once a collection was created', async () => {
		const isEnterprisePlan = vi
			.spyOn(Container.get(LicenseState), 'isEnterprisePlan')
			.mockReturnValue(false);
		await owner
			.post(`/projects/${project.id}/knowledge/collections`)
			.send({ name: 'Playbook', description: 'How we handle returns' })
			.expect(200);
		expect(await savedValue()).toBe('true');

		isEnterprisePlan.mockReturnValue(true);

		expect(await settingsService().isEnabled()).toBe(true);
	});

	describe('on the enterprise plan', () => {
		beforeEach(() => {
			vi.spyOn(Container.get(LicenseState), 'isEnterprisePlan').mockReturnValue(true);
		});

		it('is off by default', async () => {
			expect(await settingsService().isEnabled()).toBe(false);
		});

		it('keeps collections on at startup and saves it when a collection exists', async () => {
			await insertCollection();

			await settingsService().init();

			expect(await settingsService().isEnabled()).toBe(true);
			expect(await savedValue()).toBe('true');
		});

		it('leaves collections off and saves nothing without a collection', async () => {
			await settingsService().init();

			expect(await settingsService().isEnabled()).toBe(false);
			expect(await savedValue()).toBeUndefined();
		});

		it('keeps a saved off value even when a collection exists', async () => {
			await insertCollection();
			await settingsService().setEnabled(false);

			await settingsService().init();

			expect(await settingsService().isEnabled()).toBe(false);
			expect(await savedValue()).toBe('false');
		});
	});
});
