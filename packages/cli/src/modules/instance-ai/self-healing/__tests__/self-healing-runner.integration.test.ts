import { ModuleRegistry } from '@n8n/backend-common';
import { testModules } from '@n8n/backend-test-utils';
import { InstanceAiConfig } from '@n8n/config';
import { ProjectRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { createOwner } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';
import { randomUUID } from 'node:crypto';

import { SystemAgentRegistrationService } from '@/modules/agents/system-agents/system-agent-registration.service';

import { InstanceAiSettingsService } from '../../instance-ai-settings.service';
import { SelfHealingInvestigation } from '../database/self-healing-investigation.entity';
import { SelfHealingRunner } from '../self-healing-runner.service';

Container.get(InstanceAiConfig).assistantAgentEnabled = false;
beforeAll(async () => {
	await testModules.loadModules(['instance-ai', 'agents']);
});
setupTestServer({ endpointGroups: [], setupTimeout: 60_000 });

it('queues and cancels an investigation without Assistant chat', async () => {
	// Initialize only Instance AI so the Agents consumer does not drain the test queue.
	await Container.get(ModuleRegistry).initModules('main', ['instance-ai']);
	expect(Container.get(SystemAgentRegistrationService).isRegistered('self-healing')).toBe(true);
	const settings = Container.get(InstanceAiSettingsService);
	vi.spyOn(settings, 'isInstanceAiEnabled').mockReturnValue(true);
	vi.spyOn(settings, 'isSetupCompleted').mockResolvedValue(true);
	const user = await createOwner();
	const project = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(user.id);
	const runner = Container.get(SelfHealingRunner);
	const investigation = Object.assign(new SelfHealingInvestigation(), {
		id: randomUUID(),
		threadId: randomUUID(),
		runId: randomUUID(),
		projectId: project.id,
		createdAt: new Date(0),
	});
	await runner.start(investigation, user);
	await expect(runner.isInterrupted(investigation)).resolves.toBe(false);
	await runner.cancel(investigation.threadId);
	await expect(runner.isInterrupted(investigation)).resolves.toBe(true);
});
