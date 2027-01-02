import { randomUUID } from 'node:crypto';
import { GenericContainer, Wait } from 'testcontainers';

import { TEST_CONTAINER_IMAGES } from '../test-containers';
import type { HelperContext, Service, ServiceMeta, ServiceResult } from './types';

const PORT = 8080;
const CA_PATH = '/tmp/gym-ca.pem';

export interface SlackBlock {
	type: string;
	elements?: Array<{ type: string; url?: string }>;
}

type SlackState = { channels: Array<{ id: string; messages: Array<{ blocks: SlackBlock[] }> }> };

async function setupSlack(apiUrl: string, harnessToken: string) {
	async function request<T>(path: string, body?: unknown): Promise<T> {
		const response = await fetch(apiUrl + path, {
			method: body ? 'POST' : 'GET',
			headers: {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${harnessToken}`,
			},
			body: JSON.stringify(body),
		});
		if (!response.ok) throw new Error(`Gym ${path} failed (${response.status})`);
		return (await response.json()) as T;
	}

	const id = randomUUID();
	const tenant = '/tenants/' + id;
	await request('/tenants', { id, services: ['slack'] });
	const { token } = await request<{ token: string }>(tenant + '/credentials', { service: 'slack' });
	return {
		token,
		async createChannel(channelId: string) {
			await request(tenant + '/seed/slack', {
				channel: { id: channelId, name: 'test-' + channelId.toLowerCase(), members: 'U01GYMBOT01' },
			});
		},
		async getMessages(channelId: string) {
			const { channels } = await request<SlackState>(tenant + '/state/slack');
			const channel = channels.find((entry) => entry.id === channelId);
			if (!channel) throw new Error(`Slack channel ${channelId} not found`);
			return channel.messages;
		},
	};
}

type GymResult = ServiceResult<ServiceMeta> & { slack: Awaited<ReturnType<typeof setupSlack>> };

export const gym: Service<GymResult> = {
	description: 'AI Gym',
	async start(network, projectName, _options, ctx) {
		const harnessToken = randomUUID();
		const container = await new GenericContainer(TEST_CONTAINER_IMAGES.gym)
			.withEnvironment({ GYM_HARNESS_TOKEN: harnessToken })
			.withCommand([
				'--mode',
				'gym',
				'--shell',
				'reference',
				'--bind',
				'0.0.0.0',
				'--https-port',
				'443',
				'--dns-port',
				'0',
				'--max-tenants',
				'32',
			])
			.withNetwork(network)
			.withNetworkAliases('gym')
			.withExposedPorts(PORT)
			.withWaitStrategy(Wait.forHttp('/_sim/v1/ca.pem', PORT).forStatusCode(200))
			.withLabels({
				'com.docker.compose.project': projectName,
				'com.docker.compose.service': 'gym',
			})
			.withName(`${projectName}-gym`)
			.start();
		ctx?.registerContainer?.(container);
		const apiUrl = `http://${container.getHost()}:${container.getMappedPort(PORT)}/_sim/v1`;
		const response = await fetch(`${apiUrl}/ca.pem`);
		if (!response.ok) throw new Error('Cannot read the Gym CA');
		return {
			container,
			slack: await setupSlack(apiUrl, harnessToken),
			meta: {
				n8nHostnames: ['slack.com'],
				n8nFilesToMount: [{ content: await response.text(), target: CA_PATH }],
			},
		};
	},
	env: () => ({ NODE_EXTRA_CA_CERTS: CA_PATH }),
};

export function createGymHelper(ctx: HelperContext) {
	const result = ctx.serviceResults.gym as GymResult | undefined;
	if (!result) throw new Error('Gym service not found');
	return { slack: result.slack };
}

declare module './types' {
	interface ServiceHelpers {
		gym: ReturnType<typeof createGymHelper>;
	}
}
