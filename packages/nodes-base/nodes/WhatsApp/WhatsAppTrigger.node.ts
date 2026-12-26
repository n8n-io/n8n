import { createHmac } from 'crypto';
import {
	NodeOperationError,
	type IDataObject,
	type IHookFunctions,
	type INodeType,
	type INodeTypeDescription,
	type IWebhookFunctions,
	type IWebhookResponseData,
	NodeConnectionTypes,
} from 'n8n-workflow';

import {
	appWebhookSubscriptionCreate,
	appWebhookSubscriptionDelete,
	appWebhookSubscriptionList,
} from './GenericFunctions';
import type { WhatsAppPageEvent } from './types';

export const filterStatuses = (
	events: Array<{ statuses?: Array<{ status: string }> }>,
	allowedStatuses: string[] | undefined,
) => {
	if (!allowedStatuses) return events;

	// If allowedStatuses is empty filter out events with statuses
	if (!allowedStatuses.length) {
		return events.filter((event) => (event?.statuses ? false : true));
	}

	// If 'all' is not in allowedStatuses, return only events with allowed status
	if (!allowedStatuses.includes('all')) {
		return events.filter((event) => {
			const statuses = event.statuses;
			if (statuses?.length) {
				return statuses.some((status) => allowedStatuses.includes(status.status));
			}
			return true;
		});
	}

	return events;
};

/**
 * Returns true when the callback URL is a webhook URL of this node on this instance: its origin is
 * one of the instance's origins, and its path ends with `/<webhookId>/webhook`. The origin check
 * matters because a copy of the workflow on another instance has the same webhook ID.
 */
const isOwnWebhookUrl = (callbackUrl: string, ownUrls: string[], webhookId: string | undefined) => {
	if (!webhookId) return false;
	if (!URL.canParse(callbackUrl)) return false;
	const callback = new URL(callbackUrl);
	const ownOrigins = ownUrls.filter((url) => URL.canParse(url)).map((url) => new URL(url).origin);
	return (
		ownOrigins.includes(callback.origin) && callback.pathname.endsWith(`/${webhookId}/webhook`)
	);
};

export class WhatsAppTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'WhatsApp Trigger',
		name: 'whatsAppTrigger',
		schemaPath: 'WhatsApp',
		icon: 'file:whatsapp.svg',
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["event"]}}',
		description: 'Handle WhatsApp events via webhooks',
		defaults: {
			name: 'WhatsApp Trigger',
		},
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		builderHint: {
			searchHint:
				'Webhook verification is automatic — there is NO user-settable "verify token". On activation n8n registers the Meta webhook subscription and verifies Meta\'s challenge against this node\'s own auto-generated id. The whatsAppTriggerApi credential holds only Client ID and Client Secret (no verify-token field). Never tell the user to invent a verify-token string or look for a verify-token credential field; if Meta\'s "Verify token" box must be filled in manually it has to be this node\'s id, not an arbitrary value.',
		},
		credentials: [
			{
				name: 'whatsAppTriggerApi',
				required: true,
			},
		],
		webhooks: [
			{
				name: 'setup',
				httpMethod: 'GET',
				responseMode: 'onReceived',
				path: 'webhook',
			},
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			{
				displayName:
					'Due to Facebook API limitations, you can use just one WhatsApp trigger for each Facebook App',
				name: 'whatsAppNotice',
				type: 'notice',
				default: '',
			},
			{
				displayName:
					'To receive messages, subscribe your Meta app to your WhatsApp Business Account. <a href="https://docs.n8n.io/integrations/builtin/trigger-nodes/n8n-nodes-base.whatsapptrigger/" target="_blank">More info</a>',
				name: 'whatsAppSubscribeNotice',
				type: 'notice',
				default: '',
			},
			{
				displayName: 'Trigger On',
				name: 'updates',
				type: 'multiOptions',
				required: true,
				default: [],
				options: [
					{
						name: 'Account Review Update',
						value: 'account_review_update',
					},
					{
						name: 'Account Update',
						value: 'account_update',
					},
					{
						name: 'Business Capability Update',
						value: 'business_capability_update',
					},
					{
						name: 'Message Template Quality Update',
						value: 'message_template_quality_update',
					},
					{
						name: 'Message Template Status Update',
						value: 'message_template_status_update',
					},
					{
						name: 'Messages',
						value: 'messages',
					},
					{
						name: 'Phone Number Name Update',
						value: 'phone_number_name_update',
					},
					{
						name: 'Phone Number Quality Update',
						value: 'phone_number_quality_update',
					},
					{
						name: 'Security',
						value: 'security',
					},
					{
						name: 'Template Category Update',
						value: 'template_category_update',
					},
				],
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				default: {},
				placeholder: 'Add option',
				options: [
					{
						// https://developers.facebook.com/docs/whatsapp/cloud-api/webhooks/payload-examples#message-status-updates
						displayName: 'Receive Message Status Updates',
						name: 'messageStatusUpdates',
						type: 'multiOptions',
						default: ['all'],
						description:
							'WhatsApp sends notifications to the Trigger when the status of a message changes (for example from Sent to Delivered and from Delivered to Read). To avoid multiple executions for one WhatsApp message, you can set the Trigger to execute only on selected message status updates.',
						options: [
							{
								name: 'All',
								value: 'all',
							},
							{
								name: 'Deleted',
								value: 'deleted',
							},
							{
								name: 'Delivered',
								value: 'delivered',
							},
							{
								name: 'Failed',
								value: 'failed',
							},
							{
								name: 'Read',
								value: 'read',
							},
							{
								name: 'Sent',
								value: 'sent',
							},
						],
					},
				],
			},
		],
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const webhookUrl = this.getNodeWebhookUrl('default') as string;
				const credentials = await this.getCredentials('whatsAppTriggerApi');
				const updates = this.getNodeParameter('updates', []) as IDataObject[];
				const subscribedEvents = updates.sort().join(',');
				const appId = credentials.clientId as string;

				const webhooks = await appWebhookSubscriptionList.call(this, appId);

				const subscription = webhooks.find(
					(webhook) =>
						webhook.object === 'whatsapp_business_account' &&
						webhook.fields
							.map((x) => x.name)
							.sort()
							.join(',') === subscribedEvents &&
						webhook.active,
				);

				if (!subscription) {
					return false;
				}

				if (subscription.callback_url !== webhookUrl) {
					if (
						this.getMode() === 'manual' &&
						isOwnWebhookUrl(
							subscription.callback_url,
							// The test URL can use another origin than the production URL, for example when
							// only the legacy WEBHOOK_URL is set. n8n builds the REST API URL from the same
							// base as the production webhook URL.
							[webhookUrl, this.getRestApiUrl()],
							this.getNode().webhookId,
						)
					) {
						// The subscription is this node's production URL, because the workflow is published.
						throw new NodeOperationError(
							this.getNode(),
							'This workflow is published, so WhatsApp sends events to its production URL. Unpublish the workflow to test this trigger in the editor, then publish it again.',
							{ level: 'warning' },
						);
					}

					throw new NodeOperationError(
						this.getNode(),
						`The Meta app ${appId} already sends WhatsApp events to another URL, for example a trigger in another workflow. Meta allows one WhatsApp trigger for each app. Use a different Meta app for this trigger.`,
						{ level: 'warning' },
					);
				}

				if (
					subscription?.fields
						.map((x) => x.name)
						.sort()
						.join(',') !== subscribedEvents
				) {
					await appWebhookSubscriptionDelete.call(this, appId, 'whatsapp_business_account');
					return false;
				}

				return true;
			},
			async create(this: IHookFunctions): Promise<boolean> {
				const webhookUrl = this.getNodeWebhookUrl('default') as string;
				const credentials = await this.getCredentials('whatsAppTriggerApi');
				const appId = credentials.clientId as string;
				const updates = this.getNodeParameter('updates', []) as IDataObject[];
				const verifyToken = this.getNode().id;

				await appWebhookSubscriptionCreate.call(this, appId, {
					object: 'whatsapp_business_account',
					callback_url: webhookUrl,
					verify_token: verifyToken,
					fields: JSON.stringify(updates),
					include_values: true,
				});

				return true;
			},
			async delete(this: IHookFunctions): Promise<boolean> {
				const webhookUrl = this.getNodeWebhookUrl('default');
				const credentials = await this.getCredentials('whatsAppTriggerApi');
				const appId = credentials.clientId as string;

				const webhooks = await appWebhookSubscriptionList.call(this, appId);
				const ownsSubscription = webhooks.some(
					(webhook) =>
						webhook.object === 'whatsapp_business_account' && webhook.callback_url === webhookUrl,
				);

				if (ownsSubscription) {
					await appWebhookSubscriptionDelete.call(this, appId, 'whatsapp_business_account');
				}

				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const bodyData = this.getBodyData() as unknown as WhatsAppPageEvent;
		const query = this.getQueryData() as IDataObject;
		const res = this.getResponseObject();
		const req = this.getRequestObject();
		const headerData = this.getHeaderData() as IDataObject;
		const credentials = await this.getCredentials('whatsAppTriggerApi');

		// Check if we're getting facebook's challenge request (https://developers.facebook.com/docs/graph-api/webhooks/getting-started)
		if (this.getWebhookName() === 'setup') {
			if (query['hub.challenge']) {
				if (this.getNode().id !== query['hub.verify_token']) {
					return {};
				}

				res.status(200).type('text/plain').send(query['hub.challenge']).end();

				return { noWebhookResponse: true };
			}
		}

		// Meta gets the normal reply, so the log is the only place that shows a failed check.
		// Do not log the secret, the signatures, or the body.
		const logContext = { nodeName: this.getNode().name, workflowId: this.getWorkflow().id };
		const receivedSignature = headerData['x-hub-signature-256'];
		if (typeof receivedSignature !== 'string' || receivedSignature === '') {
			this.logger.warn(
				'WhatsApp Trigger ignored a request without an X-Hub-Signature-256 header. Meta signs all webhook events, so this request did not come from Meta, or a proxy removed the header.',
				logContext,
			);
			return {};
		}

		const computedSignature = createHmac('sha256', credentials.clientSecret as string)
			.update(req.rawBody)
			.digest('hex');
		if (receivedSignature !== `sha256=${computedSignature}`) {
			this.logger.warn(
				"WhatsApp Trigger ignored a request because its signature doesn't match. Make sure that the events come from the Meta app in the WhatsApp OAuth API credential. If you reset the App Secret in Meta, update the Client Secret in the credential.",
				logContext,
			);
			return {};
		}

		if (bodyData.object !== 'whatsapp_business_account') {
			return {};
		}

		const events = bodyData.entry
			.map((entry) => entry.changes)
			.flat()
			.map((change) => ({ ...change.value, field: change.field }));

		const options = this.getNodeParameter('options', {}) as { messageStatusUpdates?: string[] };

		const returnData = filterStatuses(events, options.messageStatusUpdates);

		if (returnData.length === 0) return {};

		return {
			workflowData: [this.helpers.returnJsonArray(returnData)],
		};
	}
}
