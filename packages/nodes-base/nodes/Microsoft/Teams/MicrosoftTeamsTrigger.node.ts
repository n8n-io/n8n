import { ensureError } from '@n8n/utils/errors/ensure-error';
import { isRecord } from '@n8n/utils/is-record';
import type {
	INodeType,
	INodeTypeDescription,
	IHookFunctions,
	IWebhookFunctions,
	IWebhookResponseData,
	IDataObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes } from 'n8n-workflow';

import type { MessageFilters } from './v2/helpers/message-filters';
import {
	assertMentionsMeCredential,
	errorText,
	filterChangeNotifications,
	getMessageFilters,
} from './v2/helpers/message-filters';
import type { SubscriptionResponse, WebhookNotification } from './v2/helpers/types';
import {
	createSubscriptions,
	deleteSubscriptions,
	generateClientState,
	getResourcePath,
	getStoredIds,
	getStoredSecret,
	handleLifecycleNotifications,
	isLifecycleNotification,
	listOwnSubscriptions,
	logTrigger,
	markPendingReconcile,
	parseResourceIds,
	reconcileSubscriptions,
	renewSubscriptions,
	storedSubscriptionsCover,
	verifyWebhook,
} from './v2/helpers/utils-trigger';
import { listSearch } from './v2/methods';
import { AGENT_ID_AUTH, SERVICE_PRINCIPAL_AUTH, SP_HIDE } from './v2/transport';

export class MicrosoftTeamsTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Microsoft Teams Trigger',
		name: 'microsoftTeamsTrigger',
		schemaPath: 'Microsoft/Teams',
		icon: 'file:teams.svg',
		group: ['trigger'],
		version: 1,
		description:
			'Triggers workflows in n8n based on events from Microsoft Teams, such as new messages or team updates, using specified configurations.',
		subtitle: 'Microsoft Teams Trigger',
		defaults: {
			name: 'Microsoft Teams Trigger',
		},
		credentials: [
			{
				name: 'microsoftTeamsOAuth2Api',
				required: true,
				displayOptions: {
					show: {
						authentication: ['microsoftTeamsOAuth2Api'],
					},
				},
			},
			{
				name: 'microsoftOAuth2Api',
				required: true,
				displayOptions: {
					show: {
						authentication: ['microsoftOAuth2Api'],
					},
				},
			},
			{
				name: SERVICE_PRINCIPAL_AUTH,
				required: true,
				displayOptions: {
					show: {
						authentication: [SERVICE_PRINCIPAL_AUTH],
					},
				},
			},
			{
				name: AGENT_ID_AUTH,
				required: true,
				displayOptions: {
					show: {
						authentication: [AGENT_ID_AUTH],
					},
				},
			},
		],
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			{
				displayName: 'Authentication',
				name: 'authentication',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Teams OAuth2',
						value: 'microsoftTeamsOAuth2Api',
					},
					{
						name: 'Microsoft OAuth2 (Graph)',
						value: 'microsoftOAuth2Api',
						description:
							'Generic Microsoft Graph credential. Add the Teams change-notification scopes (Team.ReadBasic.All, Channel.ReadBasic.All, Chat.Read, ChannelMessage.Read.All, TeamMember.Read.All) and grant admin consent on the credential. See the docs for the full scope string.',
					},
					{
						name: 'Service Principal (App-Only)',
						value: SERVICE_PRINCIPAL_AUTH,
						description:
							'App-only access via a Microsoft Entra app registration. App-only Graph cannot subscribe to the chats of a signed-in user, so chat triggers are unavailable. Grant the relevant application permissions (e.g. ChannelMessage.Read.All) and admin consent on the credential.',
					},
					{
						name: 'Microsoft Entra Agent ID',
						value: AGENT_ID_AUTH,
						description:
							'Access as a Microsoft Entra agent identity. Use the agent user flow or the on-behalf-of flow: the trigger reads the teams and chats of that user.',
					},
				],
				default: 'microsoftTeamsOAuth2Api',
			},
			{
				displayName: 'Trigger On',
				name: 'event',
				type: 'options',
				default: 'newChannelMessage',
				options: [
					{
						name: 'New Channel',
						value: 'newChannel',
						description: 'A new channel is created',
					},
					{
						name: 'New Channel Message',
						value: 'newChannelMessage',
						description: 'A message is posted to a channel',
					},
					{
						name: 'New Chat',
						value: 'newChat',
						description: 'A new chat is created',
					},
					{
						name: 'New Chat Message',
						value: 'newChatMessage',
						description: 'A message is posted to a chat',
					},
					{
						name: 'New Team Member',
						value: 'newTeamMember',
						description: 'A new member is added to a team',
					},
				],
				description: 'Select the event to trigger the workflow',
			},
			{
				displayName:
					'Chat triggers (New Chat, New Chat Message) are not available with the Service Principal credential. App-only Microsoft Graph cannot subscribe to the chats of a signed-in user; use an OAuth2 credential for chat triggers.',
				name: 'chatTriggerServicePrincipalNotice',
				type: 'notice',
				default: '',
				displayOptions: {
					show: {
						event: ['newChat', 'newChatMessage'],
						authentication: [SERVICE_PRINCIPAL_AUTH],
					},
				},
			},
			{
				displayName: 'Watch All Teams',
				name: 'watchAllTeams',
				type: 'boolean',
				default: false,
				description: 'Whether to watch for the event in all the available teams',
				displayOptions: {
					show: {
						event: ['newChannel', 'newChannelMessage', 'newTeamMember'],
					},
					hide: {
						...SP_HIDE,
					},
				},
			},
			{
				displayName: 'Team',
				name: 'teamId',
				type: 'resourceLocator',
				default: {
					mode: 'list',
					value: '',
				},
				required: true,
				description: 'Select a team from the list, enter an ID or a URL',
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						placeholder: 'Select a team...',
						typeOptions: {
							searchListMethod: 'getTeams',
							searchable: true,
						},
					},
					{
						displayName: 'By ID',
						name: 'id',
						type: 'string',
						placeholder: 'e.g., 61165b04-e4cc-4026-b43f-926b4e2a7182',
					},
					{
						displayName: 'By URL',
						name: 'url',
						type: 'string',
						placeholder:
							'e.g., https://teams.microsoft.com/l/team/19%3A...groupId=your-team-id&tenantId=...',
						extractValue: {
							type: 'regex',
							regex: /groupId=([0-9a-fA-F-]{36})/,
						},
					},
				],
				displayOptions: {
					show: {
						event: ['newChannel', 'newChannelMessage', 'newTeamMember'],
						// `_cnd: { not: true }` matches both `false` and `undefined`. Under SP the
						// watch-all toggle is hidden (SP_HIDE) and resolves to `undefined`; a plain
						// `[false]` would not match, so this picker would wrongly disappear.
						watchAllTeams: [{ _cnd: { not: true } }],
					},
				},
			},
			{
				displayName: 'Watch All Channels',
				name: 'watchAllChannels',
				type: 'boolean',
				default: false,
				description: 'Whether to watch for the event in all the available channels',
				displayOptions: {
					show: {
						event: ['newChannelMessage'],
						watchAllTeams: [false],
					},
					hide: {
						...SP_HIDE,
					},
				},
			},
			{
				displayName: 'Channel',
				name: 'channelId',
				type: 'resourceLocator',
				default: {
					mode: 'list',
					value: '',
				},
				required: true,
				description: 'Select a channel from the list, enter an ID or a URL',
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						placeholder: 'Select a channel...',
						typeOptions: {
							searchListMethod: 'getChannels',
							searchable: true,
						},
					},
					{
						displayName: 'By ID',
						name: 'id',
						type: 'string',
						placeholder: 'e.g., 19:-xlxyqXNSCxpI1SDzgQ_L9ZvzSR26pgphq1BJ9y7QJE1@thread.tacv2',
					},
					{
						displayName: 'By URL',
						name: 'url',
						type: 'string',
						placeholder: 'e.g., https://teams.microsoft.com/l/channel/19%3A...@thread.tacv2/...',
						extractValue: {
							type: 'regex',
							regex: /channel\/([^\/?]+)/,
						},
					},
				],
				displayOptions: {
					show: {
						event: ['newChannelMessage'],
						// `_cnd: { not: true }` matches `false` and the `undefined` that the SP-hidden
						// watch-all toggles resolve to, so the channel picker still renders under SP.
						watchAllTeams: [{ _cnd: { not: true } }],
						watchAllChannels: [{ _cnd: { not: true } }],
					},
				},
			},
			{
				displayName: 'Watch All Chats',
				name: 'watchAllChats',
				type: 'boolean',
				default: false,
				description: 'Whether to watch for the event in all the available chats',
				displayOptions: {
					show: {
						event: ['newChatMessage'],
					},
					hide: {
						...SP_HIDE,
					},
				},
			},
			{
				displayName: 'Chat',
				name: 'chatId',
				type: 'resourceLocator',
				default: {
					mode: 'list',
					value: '',
				},
				required: true,
				description: 'Select a chat from the list, enter an ID or a URL',
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						placeholder: 'Select a chat...',
						typeOptions: {
							searchListMethod: 'getChats',
							searchable: true,
						},
					},
					{
						displayName: 'By ID',
						name: 'id',
						type: 'string',
						placeholder: '19:7e2f1174-e8ee-4859-b8b1-a8d1cc63d276@unq.gbl.spaces',
					},
					{
						displayName: 'By URL',
						name: 'url',
						type: 'string',
						placeholder: 'https://teams.microsoft.com/_#/conversations/CHAT_ID',
						extractValue: {
							type: 'regex',
							regex: /conversations\/([^\/?]+)/i,
						},
					},
				],
				displayOptions: {
					show: {
						event: ['newChatMessage'],
						watchAllChats: [false],
					},
					hide: {
						...SP_HIDE,
					},
				},
			},
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				description:
					'Only trigger on messages that pass these filters. All filters share one Microsoft Graph read for each notification.',
				displayOptions: {
					show: {
						event: ['newChannelMessage', 'newChatMessage'],
					},
				},
				options: [
					{
						displayName: 'Keyword',
						name: 'keyword',
						type: 'string',
						default: '',
						description:
							'Only trigger when the message text or subject contains this text. The match ignores case.',
					},
					{
						displayName: 'Mentions Me',
						name: 'mentionsMe',
						type: 'boolean',
						default: false,
						// Not hidden under Service Principal: core drops a hidden value before the node runs,
						// and then the publish check could not refuse it.
						description:
							'Whether to trigger only when the message mentions you by name. @channel, @team and tag mentions do not count. Needs an OAuth2 credential with the User.Read permission. Publishing refuses it with a Service Principal credential.',
					},
					{
						displayName: 'Skip Bot Messages',
						name: 'skipBotMessages',
						type: 'boolean',
						default: false,
						description: 'Whether to ignore messages that a bot or app sent',
					},
					{
						displayName: 'Skip System Messages',
						name: 'skipSystemMessages',
						type: 'boolean',
						default: false,
						description: 'Whether to ignore system messages, for example "member added"',
					},
				],
			},
		],
	};

	methods = {
		listSearch,
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const event = this.getNodeParameter('event', 0) as string;
				const webhookUrl = this.getNodeWebhookUrl('default');
				const webhookData = this.getWorkflowStaticData('node');
				// `create()` owns the "Invalid Notification URL" error.
				if (!webhookUrl?.startsWith('https://')) return false;
				assertMentionsMeCredential.call(this);

				const storedIds = getStoredIds(webhookData);
				const clientState = getStoredSecret(webhookData);

				// An activation that cannot see Graph must not create blind. A throw reaches core: it
				// runs `delete()`, which also removes the stored subscriptions, and tries the
				// activation up to 5 times before it marks the trigger failed. When the activation at
				// instance start fails, the legacy activation manager queues retries instead. So
				// stored subscriptions that GET by id shows live stay: the listing allows only 40
				// requests per 20 s for an app across all tenants, and the next listing reconciles.
				// Where exactly one stored id on a required resource shows the stored secret, the node
				// tries to renew it. A failure other than a 404 only warns, and the subscription keeps
				// its expiry. A 404 means the subscription is gone: its id leaves the stored ids, and
				// the stored subscriptions stay while another stored id still covers its resource. A
				// throw here is costly: `delete()` also removes the stored secret, so the next attempt
				// cannot keep anything without a listing.
				let subscriptions: SubscriptionResponse[];
				try {
					subscriptions = await listOwnSubscriptions.call(this, webhookUrl);
				} catch (error) {
					const cover =
						clientState === undefined
							? undefined
							: await storedSubscriptionsCover.call(this, webhookUrl, clientState, event);
					if (cover !== undefined) {
						const { gone } = await renewSubscriptions.call(this, cover.renew);
						if (cover.covering.every((ids) => ids.some((id) => !gone.has(id)))) {
							if (gone.size > 0) {
								webhookData.subscriptionIds = storedIds.filter((id) => !gone.has(id));
							}
							logTrigger.call(this, 'warn', 'failed to list subscriptions, kept the stored ones', {
								error: ensureError(error).message,
							});
							markPendingReconcile(webhookData, true);
							return true;
						}
					}
					throw error;
				}

				if (clientState === undefined) {
					// Without the secret nothing own can be verified and no stored id can be trusted,
					// so `create()` starts with a fresh secret. A subscription that cannot be removed
					// keeps a secret the node does not hold, so its deliveries are rejected until it
					// expires.
					await deleteSubscriptions.call(this, [
						...subscriptions.map((subscription) => subscription.id),
						...storedIds,
					]);
					delete webhookData.subscriptionIds;
					return false;
				}

				const requiredResources = [await getResourcePath.call(this, event)].flat();
				const {
					errors: [createError],
					retry,
				} = await reconcileSubscriptions.call(this, {
					webhookUrl,
					clientState,
					requiredResources,
					subscriptions,
					// An unproven leftover is replaced: a failed create here throws, and core retries.
					holdUnproven: false,
					renewKeepers: true,
				});
				// A resource without a live subscription is a dark trigger, so the activation
				// fails with the Graph error. A failed removal only warns: the next reconcile
				// retries it, from the listing or from the stored ids.
				if (createError) throw createError;
				markPendingReconcile(webhookData, retry);
				return true;
			},

			// Runs only after `checkExists` returned false: after the no-secret sweep, or on an
			// invalid URL, which the guard below rejects before any create. So a fresh secret
			// never strands a trusted subscription.
			async create(this: IHookFunctions): Promise<boolean> {
				const event = this.getNodeParameter('event', 0) as string;
				const webhookUrl = this.getNodeWebhookUrl('default');
				const webhookData = this.getWorkflowStaticData('node');

				if (!webhookUrl?.startsWith('https://')) {
					throw new NodeApiError(this.getNode(), {
						message: 'Invalid Notification URL',
						description: `The webhook URL "${webhookUrl}" is invalid. Microsoft Graph requires an HTTPS URL.`,
					});
				}

				const clientState = generateClientState();
				const requiredResources = [await getResourcePath.call(this, event)].flat();
				const { ids, errors } = await createSubscriptions.call(
					this,
					webhookUrl,
					requiredResources,
					clientState,
				);
				if (errors.length > 0) {
					// The activation fails, so the subscriptions that landed go now. Only the ones Graph
					// refused to remove stay stored: the publication service runs `delete()` on this
					// workflow next, while the legacy manager reloads the static data from the database.
					webhookData.subscriptionIds = await deleteSubscriptions.call(this, ids);
					throw errors[0];
				}

				webhookData.subscriptionIds = ids;
				webhookData.webhookSecret = clientState;
				markPendingReconcile(webhookData, false);
				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				const webhookUrl = this.getNodeWebhookUrl('default');
				const webhookData = this.getWorkflowStaticData('node');

				const ids = new Set(getStoredIds(webhookData));
				// Earlier versions kept the ids that they could not remove at activation.
				if (Array.isArray(webhookData.staleSubscriptionIds)) {
					for (const id of webhookData.staleSubscriptionIds) {
						if (typeof id === 'string') ids.add(id);
					}
				}
				try {
					for (const { id } of await listOwnSubscriptions.call(this, webhookUrl)) ids.add(id);
				} catch (error) {
					logTrigger.call(
						this,
						'warn',
						'failed to list subscriptions, removing the stored ids only',
						{
							error: ensureError(error).message,
						},
					);
				}
				const refused = await deleteSubscriptions.call(this, ids);
				// A leftover at this URL is removed by the next publish, one at an old URL expires
				// within three days, and core ignores the result.
				delete webhookData.subscriptionIds;
				delete webhookData.webhookSecret;
				delete webhookData.staleSubscriptionIds;
				delete webhookData.pendingReconcile;
				return refused.length === 0;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const req = this.getRequestObject();
		const res = this.getResponseObject();

		// Handle Microsoft Graph validation request
		if (req.query.validationToken) {
			res.status(200).type('text/plain').send(req.query.validationToken);
			return { noWebhookResponse: true };
		}

		const accepted = verifyWebhook.call(this);
		if (accepted.length === 0) {
			res.status(401).send('Unauthorized').end();
			return { noWebhookResponse: true };
		}

		// `verifyWebhook` proved a non-empty array and dropped the items without the stored
		// clientState. When the batch also carries an accepted lifecycle item, the handler
		// lists and reconciles for the dropped ones (not in a manual run). Only records become
		// workflow items.
		const notifications: unknown[] = req.body.value;
		const rejected = notifications.length - accepted.length;
		if (rejected > 0) {
			// The ids name the leftover subscriptions; the values are capped like other logged input.
			const acceptedItems = new Set(accepted);
			const subscriptionIds = notifications
				.filter((item) => !acceptedItems.has(item))
				.flatMap((item) =>
					isRecord(item) && typeof item.subscriptionId === 'string'
						? [item.subscriptionId.slice(0, 64)]
						: [],
				)
				.slice(0, 20);
			logTrigger.call(this, 'debug', 'rejected notifications without the stored clientState', {
				rejected,
				subscriptionIds,
			});
		}
		const lifecycleNotifications = accepted.filter(isLifecycleNotification);
		const changeNotifications = accepted.filter(
			(item) => isRecord(item) && !isLifecycleNotification(item),
		) as WebhookNotification[];
		// `clientState` is the stored secret. The items do not include it.
		const toItem = ({ clientState, ...notification }: WebhookNotification) => {
			// The added fields go first. On a name clash the resourceData (or notification) value wins.
			const json: IDataObject = {
				...(typeof notification.changeType === 'string' && {
					changeType: notification.changeType,
				}),
				...(typeof notification.resource === 'string' && { resource: notification.resource }),
				...parseResourceIds(notification.resource),
				...(isRecord(notification.resourceData) ? notification.resourceData : notification),
			};
			return { json };
		};

		let filters: MessageFilters | undefined;
		let filtersError: unknown;
		try {
			filters = changeNotifications.length > 0 ? getMessageFilters.call(this) : undefined;
		} catch (error) {
			// A throw before the ack answers 5xx and Graph re-delivers, so it waits for the ack.
			filtersError = error;
		}
		// `workflowData` has one array for each output. The node has one output, so all change
		// notifications go in one array.
		if (
			lifecycleNotifications.length === 0 &&
			filters === undefined &&
			filtersError === undefined
		) {
			return { workflowData: [changeNotifications.map(toItem)] };
		}

		// Ack before any Graph call (lifecycle handling and message reads): a slow answer makes
		// Graph re-deliver.
		res.status(202).end();
		// A test run would list by the production URL and write production ids into the
		// test static data.
		const ranLifecycle = lifecycleNotifications.length > 0 && this.getMode() !== 'manual';
		if (ranLifecycle) {
			await handleLifecycleNotifications.call(this, lifecycleNotifications, rejected);
		}

		// A throw after the ack is a failed execution, but it skips the static-data save. That would
		// lose the subscription ids the lifecycle handler just wrote, so such a batch only warns.
		if (filtersError !== undefined) {
			if (!ranLifecycle) throw ensureError(filtersError);
			logTrigger.call(this, 'warn', 'failed to read the filters, notifications skipped', {
				error: errorText(filtersError),
			});
			return { noWebhookResponse: true };
		}

		let passed = changeNotifications;
		if (filters) {
			const result = await filterChangeNotifications.call(this, changeNotifications, filters);
			passed = result.passed;
			if (result.denied) {
				// Fail the execution only when nothing passed: a throw drops the passed items, and Graph
				// does not re-deliver after the 202. After the lifecycle handler ran, a throw would also
				// lose its subscription ids. Otherwise the batch emits what passed and warns.
				if (!ranLifecycle && passed.length === 0) throw result.denied;
				const { message, description } = result.denied;
				logTrigger.call(this, 'warn', description ? `${message}. ${description}` : message, {
					count: result.deniedCount,
				});
			}
		}

		// A lifecycle-only or all-filtered batch must leave `workflowData` undefined: any value
		// starts an execution.
		return passed.length > 0
			? { noWebhookResponse: true, workflowData: [passed.map(toItem)] }
			: { noWebhookResponse: true };
	}
}
