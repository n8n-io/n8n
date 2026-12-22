import { randomUUID } from 'node:crypto';
import { GenericContainer, Wait } from 'testcontainers';

import { TEST_CONTAINER_IMAGES } from '../test-containers';
import type { HelperContext, Service, ServiceMeta, ServiceResult } from './types';

const PORT = 8080;
const CA_PATH = '/tmp/gym-ca.pem';

type GymResult = ServiceResult<ServiceMeta & { apiUrl: string }>;

export const gym: Service<GymResult> = {
	description: 'AI Gym',
	async start(network, projectName, _options, ctx) {
		const container = await new GenericContainer(TEST_CONTAINER_IMAGES.gym)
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
			meta: {
				apiUrl,
				n8nHostnames: ['slack.com', 'api.anthropic.com'],
				n8nFilesToMount: [{ content: await response.text(), target: CA_PATH }],
			},
		};
	},
	env: () => ({ NODE_EXTRA_CA_CERTS: CA_PATH }),
};

export interface SlackBlock {
	type: string;
	elements?: Array<{ type: string; url?: string }>;
}

export interface SlackMessage {
	ts: string;
	text: string;
	blocks?: SlackBlock[];
}

type SlackState = { channels: Array<{ id: string; messages: SlackMessage[] }> };
type Monitor = Array<{
	service: string;
	request?: { method: string; path: string; status: number };
}>;

export class GymHelper {
	constructor(private readonly apiUrl: string) {}

	private async admin<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
		const response = await fetch(`${this.apiUrl}/tenants${path}`, {
			method,
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
		});
		if (!response.ok) throw new Error(`Gym admin ${method} failed (${response.status})`);
		return (await response.json()) as T;
	}

	private async withTenant(
		service: 'slack' | 'anthropic',
		use: (path: string, token: string) => Promise<void>,
	) {
		const id = randomUUID();
		const path = '/' + id;
		await this.admin('', 'POST', { id, services: [service] });
		try {
			const { token } = await this.admin<{ token: string }>(path + '/credentials', 'POST', {
				service,
			});
			await use(path, token);
		} finally {
			await this.admin(path, 'DELETE');
		}
	}

	async withAnthropicTenant(use: (tenant: AnthropicTenant) => Promise<void>) {
		await this.withTenant('anthropic', async (path, token) => {
			await use({
				token,
				reply: async (match, text) => {
					const { seeded } = await this.admin<{ seeded: number }>(
						path + '/seed/anthropic',
						'POST',
						{
							scripts: [{ service: 'anthropic', match, text }],
						},
					);
					if (seeded !== 1) throw new Error('Gym did not seed the Anthropic reply');
				},
			});
		});
	}

	async withSlackTenant(channel: string, use: (tenant: SlackTenant) => Promise<void>) {
		await this.withTenant('slack', async (path, token) => {
			const createChannel = async (id: string, name: string) => {
				await this.admin(path + '/seed/slack', 'POST', {
					channel: { id, name, members: 'U01GYMBOT01' },
				});
			};
			await createChannel(channel, 'test-channel');
			const getMessages = async (channelId = channel) => {
				const { channels } = await this.admin<SlackState>(path + '/state/slack');
				const target = channels.find(({ id }) => id === channelId);
				if (!target) throw new Error(`Slack channel ${channelId} not found`);
				return target.messages;
			};
			await use({
				token,
				channelId: channel,
				createChannel,
				getMessages,
				deliveredBlocks: async () => {
					const events = await this.admin<Monitor>(path + '/monitor');
					const posts = events.filter(
						({ service, request }) =>
							service === 'slack' &&
							request?.method === 'POST' &&
							request.path === '/api/chat.postMessage',
					);
					if (!posts.some(({ request }) => request?.status === 200)) {
						const statuses =
							posts.map(({ request }) => request?.status).join(', ') || 'no requests';
						throw new Error(`Slack POST /api/chat.postMessage for ${channel}: ${statuses}`);
					}
					const messages = await getMessages();
					if (messages.length !== 1 || !messages[0].blocks?.length) {
						throw new Error(
							`Expected one Slack message with blocks in ${channel}, got ${messages.length} messages`,
						);
					}
					return messages[0].blocks;
				},
			});
		});
	}
}

export interface AnthropicTenant {
	token: string;
	reply: (match: string, text: string) => Promise<void>;
}

export interface SlackTenant {
	token: string;
	channelId: string;
	createChannel: (id: string, name: string) => Promise<void>;
	getMessages: (channelId?: string) => Promise<SlackMessage[]>;
	deliveredBlocks: () => Promise<SlackBlock[]>;
}

export function createGymHelper(ctx: HelperContext) {
	const result = ctx.serviceResults.gym as GymResult | undefined;
	if (!result) throw new Error('Gym service not found');
	return new GymHelper(result.meta.apiUrl);
}

declare module './types' {
	interface ServiceHelpers {
		gym: GymHelper;
	}
}
