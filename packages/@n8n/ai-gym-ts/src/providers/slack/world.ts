import type { StoredRecord } from '../../core/store';

/**
 * The default world of Slack: one workspace with a bot, Slackbot and the `#general` and `#random`
 * channels. The IDs and names are the ones of the reference Gym, so the replies can be compared
 * with its golden file.
 */
export const TEAM_ID = 'T01ACME0001';
export const TEAM_NAME = 'Acme';
export const DOMAIN = 'acme';
export const BOT_USER_ID = 'U01GYMBOT01';
export const APP_ID = 'A01GYMAPP01';
export const SLACKBOT_ID = 'USLACKBOT';
export const GENERAL_CHANNEL_ID = 'C01GENERAL1';
export const RANDOM_CHANNEL_ID = 'C01RANDOM01';

export const KIND = {
	user: 'slack.user',
	channel: 'slack.channel',
	message: 'slack.message',
} as const;

/**
 * The seed records of each tenant. The Gym builds them once and each tenant shares them, so they
 * have no time. A reply gives them the time of the first Slack call of the tenant, as the
 * reference Gym does.
 */
export function slackSeedRecords(): Array<[kind: string, key: string, record: StoredRecord]> {
	return [
		[KIND.user, SLACKBOT_ID, user(SLACKBOT_ID, 'slackbot', 'Slackbot', false)],
		[KIND.user, BOT_USER_ID, user(BOT_USER_ID, 'gymbot', 'Gym Bot', true)],
		[
			KIND.channel,
			GENERAL_CHANNEL_ID,
			channel(GENERAL_CHANNEL_ID, 'general', true, 'Company-wide announcements'),
		],
		[
			KIND.channel,
			RANDOM_CHANNEL_ID,
			channel(RANDOM_CHANNEL_ID, 'random', false, 'Non-work banter'),
		],
	];
}

export function user(id: string, name: string, realName: string, isBot: boolean): StoredRecord {
	return {
		id,
		team_id: TEAM_ID,
		name,
		real_name: realName,
		deleted: false,
		is_bot: isBot,
		is_admin: false,
		is_owner: false,
	};
}

export function channel(
	id: string,
	name: string,
	isGeneral: boolean,
	purpose: string,
): StoredRecord {
	return {
		id,
		name,
		is_channel: true,
		is_private: false,
		is_general: isGeneral,
		is_archived: false,
		creator: BOT_USER_ID,
		topic: '',
		purpose,
		members: [BOT_USER_ID],
	};
}
