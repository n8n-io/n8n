import type { AgentIntegrationConfig } from '@n8n/api-types';
import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { CacheService } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import express from 'express';
import { randomUUID } from 'node:crypto';
import promClient from 'prom-client';
import request from 'supertest';

import { PrometheusMetricsService } from '@/metrics/prometheus';
import { createAgent } from '@test-integration/db/agents';

import { AgentsSettingsService } from '../agents-settings.service';
import { AgentHistory } from '../entities/agent-history.entity';
import { AgentTaskSnapshot } from '../entities/agent-task-snapshot.entity';
import { Agent } from '../entities/agent.entity';
import { AgentRepository } from '../repositories/agent.repository';

const slack: AgentIntegrationConfig = { type: 'slack', credentialId: 'credential-1' };
const slackWithoutCredential: AgentIntegrationConfig = { type: 'slack', credentialId: '' };
const openWebhook: AgentIntegrationConfig = {
	type: 'webhook',
	credentialId: '',
	settings: { authentication: 'none' },
};
const n8nChat: AgentIntegrationConfig = { type: 'n8n_chat', credentialId: '' };
// Stored by n8n 2.21 to 2.23, and no longer part of the integration type.
const legacySchedule = {
	type: 'schedule',
	active: true,
	cronExpression: '0 * * * *',
} as unknown as AgentIntegrationConfig;

interface AgentSetup {
	published: boolean;
	integrations?: AgentIntegrationConfig[];
	/** Enabled state of the task in the snapshot of the latest version. */
	taskEnabled?: boolean;
	/** Adds an older version that has an enabled task. */
	olderVersionHasTask?: boolean;
}

let projectId: string;

async function saveVersion(agentId: string, taskEnabled?: boolean): Promise<string> {
	const dataSource = Container.get(DataSource);
	const versionId = randomUUID();
	await dataSource.getRepository(AgentHistory).insert({ versionId, agentId, author: 'Author' });
	if (taskEnabled !== undefined) {
		await dataSource.getRepository(AgentTaskSnapshot).insert({
			versionId,
			taskId: 'task-1',
			enabled: taskEnabled,
			name: 'Task',
			objective: 'Do the task',
			cronExpression: '0 * * * *',
		});
	}
	return versionId;
}

async function setUpAgent({
	published,
	integrations = [],
	taskEnabled,
	olderVersionHasTask,
}: AgentSetup): Promise<void> {
	const agent = await createAgent({ projectId, integrations });
	if (olderVersionHasTask) await saveVersion(agent.id, true);
	const versionId = await saveVersion(agent.id, taskEnabled);
	if (published) {
		await Container.get(DataSource)
			.getRepository(Agent)
			.update(agent.id, { activeVersionId: versionId });
	}
}

beforeAll(async () => {
	await testModules.loadModules(['agents']);
	await testDb.init();
	const project = await createTeamProject();
	projectId = project.id;
});

beforeEach(async () => {
	await Container.get(DataSource).getRepository(Agent).delete({});
});

afterAll(async () => {
	await testDb.terminate();
});

describe('AgentRepository.countLive', () => {
	it.each<[string, number, AgentSetup]>([
		['published with an enabled task', 1, { published: true, taskEnabled: true }],
		['published with a Slack credential', 1, { published: true, integrations: [slack] }],
		['published with an open webhook', 1, { published: true, integrations: [openWebhook] }],
		[
			'published with an enabled task and Slack',
			1,
			{ published: true, taskEnabled: true, integrations: [slack] },
		],
		['a draft with Slack', 0, { published: false, integrations: [slack] }],
		['never published, with an enabled task', 0, { published: false, taskEnabled: true }],
		['published without a task or a channel', 0, { published: true }],
		['published with a disabled task', 0, { published: true, taskEnabled: false }],
		[
			'published with an enabled task on an older version only',
			0,
			{ published: true, olderVersionHasTask: true },
		],
		['published with n8n Chat only', 0, { published: true, integrations: [n8nChat] }],
		[
			'published with Slack without a credential',
			0,
			{ published: true, integrations: [slackWithoutCredential] },
		],
		[
			'published with a legacy schedule entry',
			0,
			{ published: true, integrations: [legacySchedule] },
		],
	])('counts an agent that is %s as %i', async (_, expected, setup) => {
		await setUpAgent(setup);

		const count = await Container.get(AgentRepository).countLive();

		expect(count).toBe(expected);
	});

	it('counts only the live agents among several', async () => {
		await setUpAgent({ published: true, taskEnabled: true });
		await setUpAgent({ published: true });
		await setUpAgent({ published: true, integrations: [slack] });
		await setUpAgent({ published: true, taskEnabled: true });
		await setUpAgent({ published: true });

		const count = await Container.get(AgentRepository).countLive();

		expect(count).toBe(3);
	});
});

describe('live agent count metric', () => {
	const app = express();

	async function scrapeLiveAgentCount(): Promise<string | undefined> {
		await Container.get(CacheService).reset();
		const { text } = await request(app).get('/metrics').expect(200);
		return text.split('\n').find((line) => line.startsWith('test_live_agent_count '));
	}

	beforeAll(async () => {
		const { metrics } = Container.get(GlobalConfig).endpoints;
		metrics.enable = true;
		metrics.includeDefaultMetrics = false;
		metrics.prefix = 'test_';
		await Container.get(CacheService).init();
		await Container.get(PrometheusMetricsService).init(app);
	});

	afterAll(() => {
		promClient.register.clear();
	});

	it('reports the live agent count on /metrics', async () => {
		await setUpAgent({ published: true, taskEnabled: true });

		const line = await scrapeLiveAgentCount();

		expect(line).toBe('test_live_agent_count 1');
	});

	it('reports 0 while agents are disabled', async () => {
		await setUpAgent({ published: true, taskEnabled: true, integrations: [slack] });
		const settings = Container.get(AgentsSettingsService);
		await settings.setEnabled(false);
		try {
			const line = await scrapeLiveAgentCount();

			expect(line).toBe('test_live_agent_count 0');
		} finally {
			await settings.setEnabled(true);
		}
	});

	it('reports NaN while the database is disconnected', async () => {
		const { connectionState } = Container.get(DbConnection);
		connectionState.connected = false;
		try {
			const line = await scrapeLiveAgentCount();

			expect(line).toBe('test_live_agent_count Nan');
		} finally {
			connectionState.connected = true;
		}
	});
});
