import type { GymClient } from './client';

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
	seq: number;
	service: string;
	request?: { method: string; path: string; status: number };
}>;

export const slack = {
	hostname: 'slack.com',
	create(client: GymClient, token: string) {
		const createChannel = async (id: string, name: string) => {
			await client.request('/seed/slack', 'POST', {
				channel: { id, name, members: 'U01GYMBOT01' },
			});
			// The worker shares its monitor. Ignore posts from earlier workflows.
			const events = await client.request<Monitor>('/monitor');
			return events.at(-1)?.seq ?? 0;
		};

		const getMessages = async (channelId: string) => {
			const { channels } = await client.request<SlackState>('/state/slack');
			const target = channels.find(({ id }) => id === channelId);
			if (!target) throw new Error(`Slack channel ${channelId} not found`);
			return target.messages;
		};
		return {
			token,
			createChannel,
			getMessages,
			deliveredBlocks: async (channel: string, after: number) => {
				const events = await client.request<Monitor>('/monitor');
				const posts = events.filter(
					({ seq, service, request }) =>
						seq > after &&
						service === 'slack' &&
						request?.method === 'POST' &&
						request.path === '/api/chat.postMessage',
				);
				if (!posts.some(({ request }) => request?.status === 200)) {
					const statuses = posts.map(({ request }) => request?.status).join(', ') || 'no requests';
					throw new Error(`Slack POST /api/chat.postMessage for ${channel}: ${statuses}`);
				}
				const messages = await getMessages(channel);
				if (messages.length !== 1 || !messages[0].blocks?.length) {
					throw new Error(
						`Expected one Slack message with blocks in ${channel}, got ${messages.length} messages`,
					);
				}
				return messages[0].blocks;
			},
		};
	},
};

export type SlackHelper = ReturnType<typeof slack.create>;
