import moment from 'moment-timezone';
import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodeListSearchItems,
	INodeListSearchResult,
	INodeParameterResourceLocator,
	INodePropertyOptions,
	INodeType,
	INodeTypeBaseDescription,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import {
	BINARY_ENCODING,
	NodeConnectionTypes,
	NodeOperationError,
	requestPath,
	SEND_AND_WAIT_OPERATION,
} from 'n8n-workflow';
import { Readable } from 'stream';

import { channelFields, channelOperations } from './ChannelDescription';
import { fileFields, fileOperations } from './FileDescription';
import {
	slackApiRequest,
	slackApiRequestAllItems,
	formatUserLabel,
	getMessageContent,
	getTarget,
	createSendAndWaitMessageBody,
	processThreadOptions,
	slackApiRequestAllItemsWithRateLimit,
	toMultiOptionsCsv,
	searchContextItems,
} from './GenericFunctions';
import {
	advancedInteractivityNotice,
	approversField,
	captureResponderField,
	channelRLC,
	messageFields,
	messageOperations,
	postDecisionBehaviorField,
	replyToMessageField,
	sendToSelector,
	unauthorizedReplyField,
	userRLC,
} from './MessageDescription';
import { reactionFields, reactionOperations } from './ReactionDescription';
import { slackSendAndWaitWebhook } from './SlackHitlWebhook';
import { starFields, starOperations } from './StarDescription';
import { userFields, userOperations } from './UserDescription';
import { userGroupFields, userGroupOperations } from './UserGroupDescription';
import { configureWaitTillDate } from '../../../utils/sendAndWait/configureWaitTillDate.util';
import { sendAndWaitWebhooksDescription } from '../../../utils/sendAndWait/descriptions';
import {
	FORM_VERSION_OVERWRITE,
	getSendAndWaitProperties,
	SEND_AND_WAIT_WAITING_TOOLTIP,
} from '../../../utils/sendAndWait/utils';

export class SlackV2 implements INodeType {
	description: INodeTypeDescription;

	constructor(baseDescription: INodeTypeBaseDescription) {
		this.description = {
			...baseDescription,
			version: [2, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7],
			defaults: {
				name: 'Slack',
			},
			inputs: [NodeConnectionTypes.Main],
			outputs: [NodeConnectionTypes.Main],
			usableAsTool: true,
			credentials: [
				{
					name: 'slackApi',
					required: true,
					displayOptions: {
						show: {
							authentication: ['accessToken'],
						},
					},
				},
				{
					name: 'slackOAuth2Api',
					required: true,
					displayOptions: {
						show: {
							authentication: ['oAuth2'],
						},
					},
				},
			],
			waitingNodeTooltip: SEND_AND_WAIT_WAITING_TOOLTIP,
			webhooks: sendAndWaitWebhooksDescription,
			properties: [
				{
					displayName: 'Authentication',
					name: 'authentication',
					type: 'options',
					options: [
						{
							name: 'Access Token',
							value: 'accessToken',
						},
						{
							name: 'OAuth2',
							value: 'oAuth2',
						},
					],
					default: 'accessToken',
				},

				{
					displayName: 'Resource',
					name: 'resource',
					type: 'options',
					noDataExpression: true,
					options: [
						{
							name: 'Channel',
							value: 'channel',
						},
						{
							name: 'File',
							value: 'file',
						},
						{
							name: 'Message',
							value: 'message',
						},
						{
							name: 'Reaction',
							value: 'reaction',
						},
						{
							name: 'Star',
							value: 'star',
						},
						{
							name: 'User',
							value: 'user',
						},
						{
							name: 'User Group',
							value: 'userGroup',
						},
					],
					default: 'message',
				},

				...channelOperations,
				...channelFields,
				...messageOperations,
				...messageFields,
				...getSendAndWaitProperties(
					[
						{ ...sendToSelector, default: 'user', displayOptions: { show: {} } },
						{
							...channelRLC,
							displayOptions: {
								show: {
									select: ['channel'],
								},
							},
						},
						{
							...userRLC,
							displayOptions: {
								show: {
									select: ['user'],
								},
							},
						},
					],
					undefined,
					[
						advancedInteractivityNotice,
						captureResponderField,
						approversField,
						unauthorizedReplyField,
						postDecisionBehaviorField,
					],
					{
						extraOptions: [replyToMessageField],
						formVersion: FORM_VERSION_OVERWRITE['n8n-nodes-base.slack'],
					},
				).filter((p) => p.name !== 'subject'),
				...starOperations,
				...starFields,
				...fileOperations,
				...fileFields,
				...reactionOperations,
				...reactionFields,
				...userOperations,
				...userFields,
				...userGroupOperations,
				...userGroupFields,
			],
		};
	}

	methods = {
		listSearch: {
			async getChannels(
				this: ILoadOptionsFunctions,
				filter?: string,
				paginationToken?: string,
			): Promise<INodeListSearchResult> {
				const qs = {
					types: 'public_channel,private_channel',
					limit: 1000,
					cursor: paginationToken,
				};
				// in case of too many rate limit errors, return cursor and allow user to lazy load by scrolling
				const { data: channels, cursor } = await slackApiRequestAllItemsWithRateLimit<{
					id: string;
					name: string;
				}>(this, 'channels', 'GET', requestPath`/conversations.list`, {}, qs, {
					onFail: 'stop',
					maxRetries: 2,
					fallbackDelay: 30_000,
				});
				const results: INodeListSearchItems[] = channels
					.map((c) => ({
						name: c.name,
						value: c.id,
					}))
					.filter(
						(c) =>
							!filter ||
							c.name.toLowerCase().includes(filter.toLowerCase()) ||
							c.value?.toString() === filter,
					)
					.sort((a, b) => {
						if (a.name.toLowerCase() < b.name.toLowerCase()) return -1;
						if (a.name.toLowerCase() > b.name.toLowerCase()) return 1;
						return 0;
					});
				return { results, paginationToken: cursor };
			},
			async getUsers(
				this: ILoadOptionsFunctions,
				filter?: string,
				paginationToken?: string,
			): Promise<INodeListSearchResult> {
				const qs = { limit: 200, cursor: paginationToken };
				const { data: users, cursor } = await slackApiRequestAllItemsWithRateLimit<{
					id: string;
					name: string;
					real_name?: string;
				}>(this, 'members', 'GET', requestPath`/users.list`, {}, qs, {
					onFail: 'stop',
					maxRetries: 2,
					fallbackDelay: 30_000,
				});
				const results: INodeListSearchItems[] = users
					.map((c) => ({
						name: formatUserLabel(c),
						value: c.id,
					}))
					// the label carries both real name and handle, so either matches the filter
					.filter(
						(c) =>
							!filter ||
							c.name.toLowerCase().includes(filter.toLowerCase()) ||
							c.value?.toString() === filter,
					)
					.sort((a, b) => {
						if (a.name.toLowerCase() < b.name.toLowerCase()) return -1;
						if (a.name.toLowerCase() > b.name.toLowerCase()) return 1;
						return 0;
					});
				return { results, paginationToken: cursor };
			},
		},
		loadOptions: {
			// Get all the users to display them to user so that they can
			// select them easily
			async getUsers(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const returnData: INodePropertyOptions[] = [];
				const { data: users } = await slackApiRequestAllItemsWithRateLimit<{
					id: string;
					name: string;
					real_name?: string;
				}>(
					this,
					'members',
					'GET',
					requestPath`/users.list`,
					{},
					{ limit: 200 },
					{ onFail: 'stop' },
				);
				for (const user of users) {
					const userName = formatUserLabel(user);
					const userId = user.id;
					returnData.push({
						name: userName,
						value: userId,
					});
				}

				// case-insensitive, so lowercase handle fallbacks aren't sorted below every real name
				returnData.sort((a, b) => {
					if (a.name.toLowerCase() < b.name.toLowerCase()) {
						return -1;
					}
					if (a.name.toLowerCase() > b.name.toLowerCase()) {
						return 1;
					}
					return 0;
				});

				return returnData;
			},
			// Get all the users to display them to user so that they can
			// select them easily
			async getChannels(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const returnData: INodePropertyOptions[] = [];
				const qs = { types: 'public_channel,private_channel', limit: 1000 };
				const channels = await slackApiRequestAllItems.call(
					this,
					'channels',
					'GET',
					requestPath`/conversations.list`,
					{},
					qs,
				);
				for (const channel of channels) {
					const channelName = channel.name;
					const channelId = channel.id;
					returnData.push({
						name: channelName,
						value: channelId,
					});
				}

				returnData.sort((a, b) => {
					if (a.name < b.name) {
						return -1;
					}
					if (a.name > b.name) {
						return 1;
					}
					return 0;
				});

				return returnData;
			},
			// Get all the users to display them to user so that they can
			// select them easily
			async getChannelsName(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const returnData: INodePropertyOptions[] = [];
				const qs = { types: 'public_channel,private_channel', limit: 1000 };
				const channels = await slackApiRequestAllItems.call(
					this,
					'channels',
					'GET',
					requestPath`/conversations.list`,
					{},
					qs,
				);
				for (const channel of channels) {
					const channelName = channel.name;
					returnData.push({
						name: channelName,
						value: channelName,
					});
				}

				returnData.sort((a, b) => {
					if (a.name < b.name) {
						return -1;
					}
					if (a.name > b.name) {
						return 1;
					}
					return 0;
				});

				return returnData;
			},
			// Get all the team fields to display them to user so that they can
			// select them easily
			async getTeamFields(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const returnData: INodePropertyOptions[] = [];
				const {
					profile: { fields },
				} = await slackApiRequest.call(this, 'GET', requestPath`/team.profile.get`);
				for (const field of fields) {
					const fieldName = field.label;
					const fieldId = field.id;
					returnData.push({
						name: fieldName,
						value: fieldId,
					});
				}
				return returnData;
			},
		},
	};

	webhook = slackSendAndWaitWebhook;

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const length = items.length;
		let qs: IDataObject;
		let responseData;
		const authentication = this.getNodeParameter('authentication', 0) as string;
		const resource = this.getNodeParameter('resource', 0);
		const operation = this.getNodeParameter('operation', 0);

		const nodeVersion = this.getNode().typeVersion;
		const instanceId = this.getInstanceId();

		if (resource === 'message' && operation === SEND_AND_WAIT_OPERATION) {
			try {
				await slackApiRequest.call(
					this,
					'POST',
					requestPath`/chat.postMessage`,
					createSendAndWaitMessageBody(this),
				);
			} catch (error) {
				if (this.continueOnFail()) {
					return [[{ json: { error: (error as JsonObject).message } }]];
				}
				throw error;
			}

			const waitTill = configureWaitTillDate(this);

			await this.putExecutionToWait(waitTill);
			return [this.getInputData()];
		}

		for (let i = 0; i < length; i++) {
			try {
				responseData = {
					error: 'Resource ' + resource + ' / operation ' + operation + ' not found!',
				};
				qs = {};
				if (resource === 'channel') {
					//https://api.slack.com/methods/conversations.archive
					if (operation === 'archive') {
						const channel = this.getNodeParameter(
							'channelId',
							i,
							{},
							{ extractValue: true },
						) as string;
						const body: IDataObject = {
							channel,
						};
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/conversations.archive`,
							body,
							qs,
						);
					}
					//https://api.slack.com/methods/conversations.close
					if (operation === 'close') {
						const channel = this.getNodeParameter(
							'channelId',
							i,
							{},
							{ extractValue: true },
						) as string;
						const body: IDataObject = {
							channel,
						};
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/conversations.close`,
							body,
							qs,
						);
					}
					//https://api.slack.com/methods/conversations.create
					if (operation === 'create') {
						let channel = this.getNodeParameter(
							'channelId',
							i,
							{},
							{ extractValue: true },
						) as string;
						channel = channel[0] === '#' ? channel.slice(1) : channel;
						const channelVisibility = this.getNodeParameter('channelVisibility', i) as string;
						const body: IDataObject = {
							name: channel,
							is_private: channelVisibility === 'private' ? true : false,
						};
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/conversations.create`,
							body,
							qs,
						);
						responseData = responseData.channel;
					}
					//https://api.slack.com/methods/conversations.kick
					if (operation === 'kick') {
						const channel = this.getNodeParameter(
							'channelId',
							i,
							{},
							{ extractValue: true },
						) as string;
						const userId = this.getNodeParameter('userId', i) as string;
						const body: IDataObject = {
							channel,
							user: userId,
						};
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/conversations.kick`,
							body,
							qs,
						);
					}
					//https://api.slack.com/methods/conversations.join
					if (operation === 'join') {
						const channel = this.getNodeParameter(
							'channelId',
							i,
							{},
							{ extractValue: true },
						) as string;
						const body: IDataObject = {
							channel,
						};
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/conversations.join`,
							body,
							qs,
						);
						responseData = responseData.channel;
					}
					//https://api.slack.com/methods/conversations.info
					if (operation === 'get') {
						const channel = this.getNodeParameter(
							'channelId',
							i,
							{},
							{ extractValue: true },
						) as string;
						qs.channel = channel;
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/conversations.info`,
							{},
							qs,
						);
						responseData = responseData.channel;
					}
					//https://api.slack.com/methods/conversations.list
					if (operation === 'getAll') {
						const returnAll = this.getNodeParameter('returnAll', i);
						const filters = this.getNodeParameter('filters', i);
						if (filters.types) {
							qs.types = toMultiOptionsCsv(filters.types);
						}
						if (filters.excludeArchived) {
							qs.exclude_archived = filters.excludeArchived as boolean;
						}
						if (returnAll) {
							responseData = await slackApiRequestAllItems.call(
								this,
								'channels',
								'GET',
								requestPath`/conversations.list`,
								{},
								qs,
							);
						} else {
							qs.limit = this.getNodeParameter('limit', i);
							responseData = await slackApiRequest.call(
								this,
								'GET',
								requestPath`/conversations.list`,
								{},
								qs,
							);
							responseData = responseData.channels;
						}
					}
					//https://api.slack.com/methods/conversations.history
					if (operation === 'history') {
						const channel = this.getNodeParameter(
							'channelId',
							i,
							{},
							{ extractValue: true },
						) as string;
						const returnAll = this.getNodeParameter('returnAll', i);
						const filters = this.getNodeParameter('filters', i);
						qs.channel = channel;
						if (filters.inclusive) {
							qs.inclusive = filters.inclusive as boolean;
						}
						if (filters.latest) {
							qs.latest = new Date(filters.latest as string).getTime() / 1000;
						}
						if (filters.oldest) {
							qs.oldest = new Date(filters.oldest as string).getTime() / 1000;
						}
						if (returnAll) {
							responseData = await slackApiRequestAllItems.call(
								this,
								'messages',
								'GET',
								requestPath`/conversations.history`,
								{},
								qs,
							);
						} else {
							qs.limit = this.getNodeParameter('limit', i);
							responseData = await slackApiRequest.call(
								this,
								'GET',
								requestPath`/conversations.history`,
								{},
								qs,
							);
							responseData = responseData.messages;
						}

						// Slack API "feature" - messages sorting breaks in-between pages when oldest is provided
						// Always sort manually in descending order to ensure consistent sorting
						if (nodeVersion >= 2.4) {
							responseData.sort((a: IDataObject, b: IDataObject) => +(b.ts ?? 0) - +(a.ts ?? 0));
						}
					}
					//https://api.slack.com/methods/conversations.invite
					if (operation === 'invite') {
						const channel = this.getNodeParameter(
							'channelId',
							i,
							{},
							{ extractValue: true },
						) as string;
						const userIds = toMultiOptionsCsv(this.getNodeParameter('userIds', i));
						const body: IDataObject = {
							channel,
							users: userIds,
						};
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/conversations.invite`,
							body,
							qs,
						);
						responseData = responseData.channel;
					}
					//https://api.slack.com/methods/conversations.leave
					if (operation === 'leave') {
						const channel = this.getNodeParameter(
							'channelId',
							i,
							{},
							{ extractValue: true },
						) as string;
						const body: IDataObject = {
							channel,
						};
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/conversations.leave`,
							body,
							qs,
						);
					}
					//https://api.slack.com/methods/conversations.members
					if (operation === 'member') {
						const returnAll = this.getNodeParameter('returnAll', 0);
						const resolveData = this.getNodeParameter('resolveData', 0);
						qs.channel = this.getNodeParameter(
							'channelId',
							i,
							{},
							{ extractValue: true },
						) as string;
						if (returnAll) {
							responseData = await slackApiRequestAllItems.call(
								this,
								'members',
								'GET',
								requestPath`/conversations.members`,
								{},
								qs,
							);
							responseData = responseData.map((member: string) => ({ member }));
						} else {
							qs.limit = this.getNodeParameter('limit', i);
							responseData = await slackApiRequest.call(
								this,
								'GET',
								requestPath`/conversations.members`,
								{},
								qs,
							);
							responseData = responseData.members.map((member: string) => ({ member }));
						}

						if (resolveData) {
							const data: IDataObject[] = [];
							for (const { member } of responseData) {
								const { user } = await slackApiRequest.call(
									this,
									'GET',
									requestPath`/users.info`,
									{},
									{ user: member },
								);
								data.push(user as IDataObject);
							}
							responseData = data;
						}
					}
					//https://api.slack.com/methods/conversations.open
					if (operation === 'open') {
						const options = this.getNodeParameter('options', i);
						const body: IDataObject = {};
						if (options.channelId) {
							body.channel = options.channelId as string;
						}
						if (options.returnIm) {
							body.return_im = options.returnIm as boolean;
						}
						if (options.users) {
							body.users = toMultiOptionsCsv(options.users);
						}
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/conversations.open`,
							body,
							qs,
						);
						responseData = responseData.channel;
					}
					//https://api.slack.com/methods/conversations.rename
					if (operation === 'rename') {
						const channel = this.getNodeParameter(
							'channelId',
							i,
							{},
							{ extractValue: true },
						) as IDataObject;
						const name = this.getNodeParameter('name', i) as IDataObject;
						const body: IDataObject = {
							channel,
							name,
						};
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/conversations.rename`,
							body,
							qs,
						);
						responseData = responseData.channel;
					}
					//https://api.slack.com/methods/conversations.replies
					if (operation === 'replies') {
						const channel = this.getNodeParameter(
							'channelId',
							i,
							{},
							{ extractValue: true },
						) as string;
						const ts = this.getNodeParameter('ts', i)?.toString() as string;
						const returnAll = this.getNodeParameter('returnAll', i);
						const filters = this.getNodeParameter('filters', i);
						qs.channel = channel;
						qs.ts = ts;
						if (filters.inclusive) {
							qs.inclusive = filters.inclusive as boolean;
						}
						if (filters.latest) {
							qs.latest = new Date(filters.latest as string).getTime() / 1000;
						}
						if (filters.oldest) {
							qs.oldest = new Date(filters.oldest as string).getTime() / 1000;
						}
						if (returnAll) {
							responseData = await slackApiRequestAllItems.call(
								this,
								'messages',
								'GET',
								requestPath`/conversations.replies`,
								{},
								qs,
							);
						} else {
							qs.limit = this.getNodeParameter('limit', i);
							responseData = await slackApiRequest.call(
								this,
								'GET',
								requestPath`/conversations.replies`,
								{},
								qs,
							);
							responseData = responseData.messages;
						}
					}
					//https://api.slack.com/methods/conversations.setPurpose
					if (operation === 'setPurpose') {
						const channel = this.getNodeParameter(
							'channelId',
							i,
							{},
							{ extractValue: true },
						) as IDataObject;
						const purpose = this.getNodeParameter('purpose', i) as IDataObject;
						const body: IDataObject = {
							channel,
							purpose,
						};
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/conversations.setPurpose`,
							body,
							qs,
						);
						responseData = responseData.channel;
					}
					//https://api.slack.com/methods/conversations.setTopic
					if (operation === 'setTopic') {
						const channel = this.getNodeParameter(
							'channelId',
							i,
							{},
							{ extractValue: true },
						) as IDataObject;
						const topic = this.getNodeParameter('topic', i) as IDataObject;
						const body: IDataObject = {
							channel,
							topic,
						};
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/conversations.setTopic`,
							body,
							qs,
						);
						responseData = responseData.channel;
					}
					//https://api.slack.com/methods/conversations.unarchive
					if (operation === 'unarchive') {
						const channel = this.getNodeParameter(
							'channelId',
							i,
							{},
							{ extractValue: true },
						) as string;
						const body: IDataObject = {
							channel,
						};
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/conversations.unarchive`,
							body,
							qs,
						);
					}
				}
				if (resource === 'message') {
					//https://api.slack.com/methods/chat.postMessage
					if (operation === 'post') {
						const select = this.getNodeParameter('select', i) as 'user' | 'channel';
						const target = getTarget(this, i, select);
						const { sendAsUser } = this.getNodeParameter('otherOptions', i) as IDataObject;
						const content = getMessageContent.call(this, i, nodeVersion, instanceId);

						const body: IDataObject = {
							channel: target,
							...content,
						};
						if (authentication === 'accessToken' && sendAsUser !== '' && sendAsUser !== undefined) {
							body.username = sendAsUser;
						}

						// Add all the other options to the request
						const otherOptions = this.getNodeParameter('otherOptions', i) as IDataObject;
						let action = 'postMessage';
						if (otherOptions.ephemeral) {
							const ephemeral = otherOptions.ephemeral as IDataObject;
							if (select === 'channel') {
								const ephemeralValues = ephemeral.ephemeralValues as IDataObject;
								const userRlc = ephemeralValues.user as INodeParameterResourceLocator;
								body.user =
									userRlc.value?.toString().slice(0, 1) !== '@' && userRlc.mode === 'username'
										? `@${userRlc.value}`
										: userRlc.value;
								action = 'postEphemeral';
							} else if (select === 'user') {
								body.user = target;
								action = 'postEphemeral';
							}
						}

						const threadParams = processThreadOptions(otherOptions.thread_ts as IDataObject);
						Object.assign(body, threadParams);
						delete otherOptions.thread_ts;
						delete otherOptions.ephemeral;
						if (otherOptions.botProfile) {
							const botProfile = otherOptions.botProfile as IDataObject;
							const botProfileValues = botProfile.imageValues as IDataObject;
							Object.assign(
								body,
								botProfileValues.profilePhotoType === 'image'
									? { icon_url: botProfileValues.icon_url }
									: { icon_emoji: botProfileValues.icon_emoji },
							);
						}
						delete otherOptions.botProfile;
						Object.assign(body, otherOptions);
						if (
							select === 'user' &&
							action === 'postEphemeral' &&
							(this.getNodeParameter('user', i) as INodeParameterResourceLocator)?.mode ===
								'username'
						) {
							throw new NodeOperationError(
								this.getNode(),
								'You cannot send ephemeral messages using User type "By username". Please use "From List" or "By ID".',
							);
						} else {
							responseData = await slackApiRequest.call(
								this,
								'POST',
								requestPath`/chat.${action}`,
								body,
								qs,
							);
						}
					}
					//https://api.slack.com/methods/chat.scheduleMessage
					if (operation === 'schedule') {
						const select = this.getNodeParameter('select', i) as 'user' | 'channel';
						const target = getTarget(this, i, select);
						const { sendAsUser } = this.getNodeParameter('otherOptions', i) as IDataObject;
						const postAt = this.getNodeParameter('postAt', i) as string;
						const content = getMessageContent.call(this, i, nodeVersion, instanceId);

						const body: IDataObject = {
							channel: target,
							post_at: Math.floor(new Date(postAt).getTime() / 1000),
							...content,
						};
						if (authentication === 'accessToken' && sendAsUser !== '' && sendAsUser !== undefined) {
							body.username = sendAsUser;
						}

						const otherOptions = this.getNodeParameter('otherOptions', i) as IDataObject;
						const threadParams = processThreadOptions(otherOptions.thread_ts as IDataObject);
						Object.assign(body, threadParams);
						delete otherOptions.thread_ts;
						delete otherOptions.ephemeral;
						if (otherOptions.botProfile) {
							const botProfile = otherOptions.botProfile as IDataObject;
							const botProfileValues = botProfile.imageValues as IDataObject;
							Object.assign(
								body,
								botProfileValues.profilePhotoType === 'image'
									? { icon_url: botProfileValues.icon_url }
									: { icon_emoji: botProfileValues.icon_emoji },
							);
						}
						delete otherOptions.botProfile;
						Object.assign(body, otherOptions);

						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/chat.scheduleMessage`,
							body,
							qs,
						);
					}
					//https://api.slack.com/methods/chat.deleteScheduledMessage
					if (operation === 'deleteScheduled') {
						const channel = this.getNodeParameter(
							'channelId',
							i,
							{},
							{ extractValue: true },
						) as string;
						const scheduledMessageId = this.getNodeParameter('scheduledMessageId', i) as string;
						const body: IDataObject = {
							channel,
							scheduled_message_id: scheduledMessageId,
						};
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/chat.deleteScheduledMessage`,
							body,
							qs,
						);
					}
					//https://api.slack.com/methods/chat.scheduledMessages.list
					if (operation === 'getManyScheduled') {
						const returnAll = this.getNodeParameter('returnAll', i);
						const filters = this.getNodeParameter('filters', i) as IDataObject;
						if (filters.channelId) {
							qs.channel = this.getNodeParameter('filters.channelId', i, '', {
								extractValue: true,
							}) as string;
						}
						if (filters.latest) {
							qs.latest = Math.floor(new Date(filters.latest as string).getTime() / 1000);
						}
						if (filters.oldest) {
							qs.oldest = Math.floor(new Date(filters.oldest as string).getTime() / 1000);
						}
						if (returnAll) {
							responseData = await slackApiRequestAllItems.call(
								this,
								'scheduled_messages',
								'GET',
								requestPath`/chat.scheduledMessages.list`,
								{},
								qs,
							);
						} else {
							qs.limit = this.getNodeParameter('limit', i);
							responseData = await slackApiRequest.call(
								this,
								'GET',
								requestPath`/chat.scheduledMessages.list`,
								{},
								qs,
							);
							responseData = responseData.scheduled_messages;
						}
					}
					//https://api.slack.com/methods/chat.update
					if (operation === 'update') {
						const channel = this.getNodeParameter(
							'channelId',
							i,
							{},
							{ extractValue: true },
						) as string;
						const ts = this.getNodeParameter('ts', i)?.toString() as string;
						const content = getMessageContent.call(this, i, nodeVersion, instanceId);

						const body: IDataObject = {
							channel,
							ts,
							...content,
						};

						// Add all the other options to the request
						const updateFields = this.getNodeParameter('updateFields', i);
						Object.assign(body, updateFields);
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/chat.update`,
							body,
							qs,
						);
					}
					//https://api.slack.com/methods/chat.delete
					if (operation === 'delete') {
						const select = this.getNodeParameter('select', i) as string;
						let target =
							select === 'channel'
								? (this.getNodeParameter('channelId', i, undefined, {
										extractValue: true,
									}) as string)
								: (this.getNodeParameter('user', i, undefined, {
										extractValue: true,
									}) as string);

						if (
							select === 'user' &&
							(this.getNodeParameter('user', i) as IDataObject).mode === 'username'
						) {
							target = target.slice(0, 1) === '@' ? target : `@${target}`;
						}
						const timestamp = this.getNodeParameter('timestamp', i)?.toString() as string;
						const body: IDataObject = {
							channel: target,
							ts: timestamp,
						};
						// Add all the other options to the request
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/chat.delete`,
							body,
							qs,
						);
					}
					//https://api.slack.com/methods/chat.getPermalink
					if (operation === 'getPermalink') {
						const channel = this.getNodeParameter(
							'channelId',
							i,
							{},
							{ extractValue: true },
						) as string;
						const timestamp = this.getNodeParameter('timestamp', i)?.toString() as string;
						qs = {
							channel,
							message_ts: timestamp,
						};
						responseData = await slackApiRequest.call(
							this,
							'GET',
							requestPath`/chat.getPermalink`,
							{},
							qs,
						);
					}
					//https://api.slack.com/methods/search.messages
					//https://docs.slack.dev/reference/methods/assistant.search.context
					if (operation === 'search') {
						let query = this.getNodeParameter('query', i) as string;
						const sort = this.getNodeParameter('sort', i) as string;
						const returnAll = this.getNodeParameter('returnAll', i, false);
						const options = this.getNodeParameter('options', i);
						const sortBy = sort === 'relevance' ? 'score' : 'timestamp';
						const sortDir = sort === 'asc' ? 'asc' : 'desc';

						if (nodeVersion >= 2.7) {
							// assistant.search.context has no argument for this - its `modifiers` only
							// applies to term clauses - so the filter goes in the query text, which
							// Slack parses channel filters out of
							for (const channel of toMultiOptionsCsv(options.searchChannel)
								.split(',')
								.filter(Boolean)) {
								query += ` in:${channel}`;
							}
							// channel_types/content_types are array args: the JSON body needs real
							// arrays, not the comma-separated form used for query-string params
							const body: IDataObject = {
								query,
								content_types: ['messages'],
								sort: sortBy,
								sort_dir: sortDir,
							};
							const channelTypes = toMultiOptionsCsv(options.channelTypes);
							if (channelTypes) {
								body.channel_types = channelTypes.split(',');
							}
							const timezone = this.getTimezone();
							if (options.after) {
								body.after = moment.tz(options.after as string, timezone).unix();
							}
							if (options.before) {
								body.before = moment.tz(options.before as string, timezone).unix();
							}
							if (options.keywordSearchOnly) {
								body.disable_semantic_search = true;
							}
							if (options.includeArchivedChannels) {
								body.include_archived_channels = true;
							}
							if (options.includeBots) {
								body.include_bots = true;
							}
							if (options.includeMessageBlocks) {
								body.include_message_blocks = true;
							}

							responseData = await searchContextItems.call(
								this,
								body,
								this.getNodeParameter('limit', i) as number,
							);
						} else {
							if (options.searchChannel) {
								const channel = options.searchChannel as IDataObject[];
								for (const channelItem of channel) {
									query += ` in:${channelItem}`;
								}
							}
							qs = {
								query,
								sort: sortBy,
								sort_dir: sortDir,
							};
							if (returnAll) {
								responseData = await slackApiRequestAllItems.call(
									this,
									'messages',
									'GET',
									requestPath`/search.messages`,
									{},
									qs,
								);
							} else {
								qs.count = this.getNodeParameter('limit', i);
								responseData = await slackApiRequest.call(
									this,
									'POST',
									requestPath`/search.messages`,
									{},
									qs,
								);
								responseData = responseData.messages.matches;
							}
						}
					}
				}
				if (resource === 'reaction') {
					const channel = this.getNodeParameter(
						'channelId',
						i,
						{},
						{ extractValue: true },
					) as string;
					const timestamp = this.getNodeParameter('timestamp', i)?.toString() as string;
					//https://api.slack.com/methods/reactions.add
					if (operation === 'add') {
						const name = this.getNodeParameter('name', i) as string;
						const body: IDataObject = {
							channel,
							name,
							timestamp,
						};
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/reactions.add`,
							body,
							qs,
						);
					}
					//https://api.slack.com/methods/reactions.remove
					if (operation === 'remove') {
						const name = this.getNodeParameter('name', i) as string;
						const body: IDataObject = {
							channel,
							name,
							timestamp,
						};
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/reactions.remove`,
							body,
							qs,
						);
					}
					//https://api.slack.com/methods/reactions.get
					if (operation === 'get') {
						qs.channel = channel;
						qs.timestamp = timestamp;
						responseData = await slackApiRequest.call(
							this,
							'GET',
							requestPath`/reactions.get`,
							{},
							qs,
						);
					}
				}
				if (resource === 'star') {
					//https://api.slack.com/methods/stars.add
					if (operation === 'add') {
						const options = this.getNodeParameter('options', i);
						const target = this.getNodeParameter('target', i) as string;
						const channel = this.getNodeParameter(
							'channelId',
							i,
							{},
							{ extractValue: true },
						) as string;
						const body: IDataObject = {};
						body.channel = channel;

						if (target === 'message') {
							const timestamp = this.getNodeParameter('timestamp', i)?.toString() as string;
							body.timestamp = timestamp;
						}
						if (target === 'file') {
							const file = this.getNodeParameter('fileId', i) as string;
							body.file = file;
						}
						if (options.fileComment) {
							body.file_comment = options.fileComment as string;
						}
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/stars.add`,
							body,
							qs,
						);
					}
					//https://api.slack.com/methods/stars.remove
					if (operation === 'delete') {
						const options = this.getNodeParameter('options', i);
						const body: IDataObject = {};
						if (options.channelId) {
							body.channel = options.channelId as string;
						}
						if (options.fileId) {
							body.file = options.fileId as string;
						}
						if (options.fileComment) {
							body.file_comment = options.fileComment as string;
						}
						if (options.timestamp) {
							body.timestamp = options.timestamp as string;
						}
						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/stars.remove`,
							body,
							qs,
						);
					}
					//https://api.slack.com/methods/stars.list
					if (operation === 'getAll') {
						const returnAll = this.getNodeParameter('returnAll', i);
						if (returnAll) {
							responseData = await slackApiRequestAllItems.call(
								this,
								'items',
								'GET',
								requestPath`/stars.list`,
								{},
								qs,
							);
						} else {
							qs.limit = this.getNodeParameter('limit', i);
							responseData = await slackApiRequest.call(
								this,
								'GET',
								requestPath`/stars.list`,
								{},
								qs,
							);
							responseData = responseData.items;
						}
					}
				}
				if (resource === 'file') {
					//https://api.slack.com/methods/files.upload
					if (operation === 'upload') {
						const options = this.getNodeParameter('options', i);
						const body: IDataObject = {};
						const fileBody: IDataObject = {};

						if (options.channelIds) {
							body.channels = toMultiOptionsCsv(options.channelIds);
						}
						if (options.channelId) {
							body.channel_id = options.channelId as string;
						}
						if (options.initialComment) {
							body.initial_comment = options.initialComment as string;
						}
						if (options.threadTs) {
							body.thread_ts = options.threadTs as string;
						}
						if (options.title) {
							if (nodeVersion <= 2.1) {
								body.title = options.title as string;
							}
						}

						if (this.getNodeParameter('binaryData', i, false) || nodeVersion > 2.1) {
							const binaryPropertyName = this.getNodeParameter('binaryPropertyName', i);
							const binaryData = this.helpers.assertBinaryData(i, binaryPropertyName);

							let fileSize: number;
							let uploadData: Buffer | Readable;
							if (binaryData.id) {
								const metadata = await this.helpers.getBinaryMetadata(binaryData.id);
								fileSize = metadata.fileSize;
								uploadData = await this.helpers.getBinaryStream(binaryData.id);
							} else {
								uploadData = Buffer.from(binaryData.data, BINARY_ENCODING);
								fileSize = uploadData.length;
							}

							try {
								if (nodeVersion <= 2.1) {
									body.file = {
										value: uploadData,
										options: {
											filename: binaryData.fileName,
											contentType: binaryData.mimeType,
										},
									};

									responseData = await slackApiRequest.call(
										this,
										'POST',
										requestPath`/files.upload`,
										{},
										qs,
										{ 'Content-Type': 'multipart/form-data' },
										{ formData: body },
									);
									responseData = responseData.file;
								} else {
									fileBody.file = {
										value: uploadData,
										options: {
											filename: binaryData.fileName,
											contentType: binaryData.mimeType,
										},
									};

									const uploadUrl = await slackApiRequest.call(
										this,
										'GET',
										requestPath`/files.getUploadURLExternal`,
										{},
										{
											filename: options.fileName ? options.fileName : binaryData.fileName,
											length: fileSize,
										},
									);
									await slackApiRequest.call(
										this,
										'POST',
										uploadUrl.upload_url,
										{},
										qs,
										{ 'Content-Type': 'multipart/form-data' },
										{ formData: fileBody },
									);
									body.files = [
										{
											id: uploadUrl.file_id,
											title: options.title ? options.title : binaryData.fileName,
										},
									];
									responseData = await slackApiRequest.call(
										this,
										'POST',
										requestPath`/files.completeUploadExternal`,
										body,
									);
									responseData = responseData.files;
								}
							} catch (error) {
								// A request that succeeds owns the stream. The transport closes it when the request closes.
								if (uploadData instanceof Readable) {
									uploadData.destroy();
								}
								throw error;
							}
						} else {
							const fileContent = this.getNodeParameter('fileContent', i) as string;
							body.content = fileContent;
							responseData = await slackApiRequest.call(
								this,
								'POST',
								requestPath`/files.upload`,
								body,
								qs,
								{ 'Content-Type': 'application/x-www-form-urlencoded' },
								{ form: body },
							);
							responseData = responseData.file;
						}
					}
					//https://api.slack.com/methods/files.list
					if (operation === 'getAll') {
						const returnAll = this.getNodeParameter('returnAll', i);
						const filters = this.getNodeParameter('filters', i);
						if (filters.channelId) {
							qs.channel = filters.channelId as string;
						}
						if (filters.showFilesHidden) {
							qs.show_files_hidden_by_limit = filters.showFilesHidden as boolean;
						}
						if (filters.tsFrom) {
							qs.ts_from = filters.tsFrom as string;
						}
						if (filters.tsTo) {
							qs.ts_to = filters.tsTo as string;
						}
						if (filters.types) {
							qs.types = toMultiOptionsCsv(filters.types);
						}
						if (filters.userId) {
							qs.user = filters.userId as string;
						}
						if (returnAll) {
							responseData = await slackApiRequestAllItems.call(
								this,
								'files',
								'GET',
								requestPath`/files.list`,
								{},
								qs,
							);
						} else {
							qs.count = this.getNodeParameter('limit', i);
							responseData = await slackApiRequest.call(
								this,
								'GET',
								requestPath`/files.list`,
								{},
								qs,
							);
							responseData = responseData.files;
						}
					}
					//https://api.slack.com/methods/files.info
					if (operation === 'get') {
						const fileId = this.getNodeParameter('fileId', i) as string;
						qs.file = fileId;
						responseData = await slackApiRequest.call(
							this,
							'GET',
							requestPath`/files.info`,
							{},
							qs,
						);
						responseData = responseData.file;
					}
				}
				if (resource === 'user') {
					//https://api.slack.com/methods/users.info
					if (operation === 'info') {
						qs.user = this.getNodeParameter('user', i, undefined, { extractValue: true }) as string;
						responseData = await slackApiRequest.call(
							this,
							'GET',
							requestPath`/users.info`,
							{},
							qs,
						);
						responseData = responseData.user;
					}
					//https://api.slack.com/methods/users.lookupByEmail
					if (operation === 'lookupByEmail') {
						qs.email = this.getNodeParameter('email', i) as string;
						responseData = await slackApiRequest.call(
							this,
							'GET',
							requestPath`/users.lookupByEmail`,
							{},
							qs,
						);
						responseData = responseData.user;
					}
					//https://api.slack.com/methods/users.list
					if (operation === 'getAll') {
						const returnAll = this.getNodeParameter('returnAll', i);
						if (returnAll) {
							responseData = await slackApiRequestAllItems.call(
								this,
								'members',
								'GET',
								requestPath`/users.list`,
								{},
								qs,
							);
						} else {
							qs.limit = this.getNodeParameter('limit', i);
							responseData = await slackApiRequest.call(
								this,
								'GET',
								requestPath`/users.list`,
								{},
								qs,
							);
							responseData = responseData.members;
						}
					}
					//https://api.slack.com/methods/users.getPresence
					if (operation === 'getPresence') {
						qs.user = this.getNodeParameter('user', i, undefined, { extractValue: true }) as string;
						responseData = await slackApiRequest.call(
							this,
							'GET',
							requestPath`/users.getPresence`,
							{},
							qs,
						);
					}
					if (operation === 'getProfile') {
						qs.user = this.getNodeParameter('user', i, undefined, { extractValue: true }) as string;
						responseData = await slackApiRequest.call(
							this,
							'GET',
							requestPath`/users.profile.get`,
							{},
							qs,
						);
						responseData = responseData.profile;
					}
					if (operation === 'updateProfile') {
						const options = this.getNodeParameter('options', i);
						const timezone = this.getTimezone();

						const body: IDataObject = {};
						let status;
						if (options.status) {
							status = ((options.status as IDataObject)?.set_status as IDataObject[])[0];
							if (status.status_expiration === undefined) {
								status.status_expiration = 0;
							} else {
								status.status_expiration = moment
									.tz(status.status_expiration as string, timezone)
									.unix();
							}
							Object.assign(body, status);
							delete options.status;
						}

						if (options.customFieldUi) {
							const customFields = (options.customFieldUi as IDataObject)
								.customFieldValues as IDataObject[];

							const fields: IDataObject = {};

							for (const customField of customFields) {
								fields[customField.id as string] = {
									value: customField.value,
									alt: customField.alt,
								};
							}

							options.fields = fields;
						}

						Object.assign(body, options);
						let requestBody: IDataObject = { profile: body };

						let userId;
						if (options.user) {
							userId = options.user;
							delete body.user;
							requestBody = { profile: body, user: userId };
						}

						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/users.profile.set`,
							requestBody,
							qs,
						);

						responseData = responseData.profile;
					}
				}

				if (resource === 'userGroup') {
					//https://api.slack.com/methods/usergroups.create
					if (operation === 'create') {
						const name = this.getNodeParameter('name', i) as string;

						const options = this.getNodeParameter('Options', i);

						const body: IDataObject = {
							name,
						};

						Object.assign(body, options);

						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/usergroups.create`,
							body,
							qs,
						);

						responseData = responseData.usergroup;
					}
					//https://api.slack.com/methods/usergroups.enable
					if (operation === 'enable') {
						const userGroupId = this.getNodeParameter('userGroupId', i) as string;

						const options = this.getNodeParameter('option', i);

						const body: IDataObject = {
							usergroup: userGroupId,
						};

						Object.assign(body, options);

						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/usergroups.enable`,
							body,
							qs,
						);

						responseData = responseData.usergroup;
					}
					//https://api.slack.com/methods/usergroups.disable
					if (operation === 'disable') {
						const userGroupId = this.getNodeParameter('userGroupId', i) as string;

						const options = this.getNodeParameter('options', i);

						const body: IDataObject = {
							usergroup: userGroupId,
						};

						Object.assign(body, options);

						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/usergroups.disable`,
							body,
							qs,
						);

						responseData = responseData.usergroup;
					}

					//https://api.slack.com/methods/usergroups.list
					if (operation === 'getAll') {
						const returnAll = this.getNodeParameter('returnAll', i);

						const options = this.getNodeParameter('options', i);

						Object.assign(qs, options);

						responseData = await slackApiRequest.call(
							this,
							'GET',
							requestPath`/usergroups.list`,
							{},
							qs,
						);

						responseData = responseData.usergroups;

						if (!returnAll) {
							const limit = this.getNodeParameter('limit', i);

							responseData = responseData.slice(0, limit);
						}
					}

					//https://api.slack.com/methods/usergroups.update
					if (operation === 'update') {
						const userGroupId = this.getNodeParameter('userGroupId', i) as string;

						const updateFields = this.getNodeParameter('updateFields', i);

						const body: IDataObject = {
							usergroup: userGroupId,
						};

						Object.assign(body, updateFields);

						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/usergroups.update`,
							body,
							qs,
						);

						responseData = responseData.usergroup;
					}
					//https://api.slack.com/methods/usergroups.users.update
					if (operation === 'updateUsers') {
						const userGroupId = this.getNodeParameter('userGroupId', i) as string;

						const usersToAdd = this.getNodeParameter('users', i) as string[];

						const options = this.getNodeParameter('options', i);

						// First, get the current list of users in the group
						const currentGroupData = await slackApiRequest.call(
							this,
							'GET',
							requestPath`/usergroups.list`,
							{},
							{ ...qs, include_users: true, usergroup: userGroupId },
						);

						// Find the specific user group from the list
						const currentGroup = currentGroupData.usergroups.find(
							(group: IDataObject) => group.id === userGroupId,
						);

						// Get existing users or default to empty array
						const existingUsers = (currentGroup?.users as string[]) || [];

						// Merge existing users with new users, removing duplicates
						const allUsers = [...new Set([...existingUsers, ...usersToAdd])];

						const body: IDataObject = {
							usergroup: userGroupId,
							users: allUsers.join(','),
						};

						Object.assign(body, options);

						responseData = await slackApiRequest.call(
							this,
							'POST',
							requestPath`/usergroups.users.update`,
							body,
							qs,
						);

						responseData = responseData.usergroup;
					}
					//https://api.slack.com/methods/usergroups.list
					if (operation === 'getUsers') {
						const userGroupId = this.getNodeParameter('userGroupId', i) as string;

						const options = this.getNodeParameter('options', i);

						const resolveData = options.resolveData ?? true;

						// Get the user group with user list
						const groupData = await slackApiRequest.call(
							this,
							'GET',
							requestPath`/usergroups.list`,
							{},
							{ ...qs, include_users: true, usergroup: userGroupId },
						);

						// Find the specific user group
						const userGroup = groupData.usergroups.find(
							(group: IDataObject) => group.id === userGroupId,
						);

						if (!userGroup) {
							throw new NodeOperationError(
								this.getNode(),
								`User group with ID "${userGroupId}" not found`,
							);
						}

						const userIds = (userGroup.users as string[]) || [];

						if (resolveData && userIds.length > 0) {
							// Fetch full user details for each user
							const users: IDataObject[] = [];
							for (const userId of userIds) {
								const { user } = await slackApiRequest.call(
									this,
									'GET',
									requestPath`/users.info`,
									{},
									{ user: userId },
								);
								users.push(user as IDataObject);
							}
							responseData = users;
						} else {
							// Return just the user IDs
							responseData = userIds.map((userId: string) => ({ id: userId }));
						}
					}
				}
				const executionData = this.helpers.constructExecutionMetaData(
					this.helpers.returnJsonArray(responseData as IDataObject[]),
					{ itemData: { item: i } },
				);
				returnData.push(...executionData);
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({ json: { error: (error as JsonObject).message } });
					continue;
				}
				throw error;
			}
		}
		return [returnData];
	}
}
