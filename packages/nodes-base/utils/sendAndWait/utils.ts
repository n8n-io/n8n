import isbot from 'isbot';
import { getHtmlSandboxCSP, isFormHtmlSandboxingDisabled } from 'n8n-core';
import type {
	FormFieldsParameter,
	IDataObject,
	IDisplayOptions,
	IExecuteFunctions,
	INode,
	INodeProperties,
	INodePropertyCollection,
	INodePropertyOptions,
	IWebhookFunctions,
} from 'n8n-workflow';
import {
	checkConditions,
	NodeOperationError,
	SEND_AND_WAIT_OPERATION,
	updateDisplayOptions,
} from 'n8n-workflow';

import { cssVariables } from '../../nodes/Form/cssVariables';
import { formFieldsProperties } from '../../nodes/Form/Form.node';
import {
	parseFormFields,
	parseJsonFormFields,
	prepareFormData,
	prepareFormFields,
	prepareFormReturnItem,
} from '../../nodes/Form/utils/utils';
import { escapeHtml } from '../utilities';
import { limitWaitTimeOption } from './descriptions';
import {
	ACTION_RECORDED_PAGE,
	BUTTON_STYLE_PRIMARY,
	BUTTON_STYLE_SECONDARY,
	createEmailBodyWithN8nAttribution,
	createEmailBodyWithoutN8nAttribution,
} from './email-templates';
import type { IEmail } from './interfaces';

export type SendAndWaitConfig = {
	title: string;
	message: string;
	options: Array<{ label: string; url: string; style: string; approved: boolean }>;
	appendAttribution?: boolean;
};

type FormResponseTypeOptions = {
	messageButtonLabel?: string;
	responseFormTitle?: string;
	responseFormDescription?: string;
	responseFormButtonLabel?: string;
	responseFormCustomCss?: string;
};

const INPUT_FIELD_IDENTIFIER = 'field-0';

const appendAttributionOption: INodeProperties = {
	displayName: 'Append n8n Attribution',
	name: 'appendAttribution',
	type: 'boolean',
	default: true,
	description:
		'Whether to include the phrase "This message was sent automatically with n8n" to the end of the message',
};

// Custom Form Fields ------------------------------------------------------------

/**
 * The Form node version that the Custom Form response type follows, from a host node version.
 *
 * The form element definitions come from the Form node and use `@version` conditions for the
 * Form node versions. In a host node, these conditions check the host node version instead.
 */
export type FormVersion = {
	/** The Form node version whose form elements and output keys the custom form uses. */
	version: number;
	/** The first host node version that uses `version`. */
	fromNodeVersion: number;
};

/**
 * The Form version of each node that overwrites its legacy custom form. A node that is not in
 * this map uses the legacy version: its `@version` conditions check its own node version.
 * Slack versions already match the Form node versions. Its entry only pins Slack to Form 2.5.
 */
export const FORM_VERSION_OVERWRITE: Record<string, FormVersion> = {
	'n8n-nodes-base.discord': { version: 2.5, fromNodeVersion: 2.1 },
	'n8n-nodes-base.emailSend': { version: 2.5, fromNodeVersion: 2.2 },
	'n8n-nodes-base.gmail': { version: 2.5, fromNodeVersion: 2.3 },
	'n8n-nodes-base.googleChat': { version: 2.5, fromNodeVersion: 1.1 },
	'n8n-nodes-base.microsoftOutlook': { version: 2.5, fromNodeVersion: 2.1 },
	'n8n-nodes-base.microsoftTeams': { version: 2.5, fromNodeVersion: 2.1 },
	'n8n-nodes-base.slack': { version: 2.5, fromNodeVersion: 2.5 },
	'n8n-nodes-base.telegram': { version: 2.5, fromNodeVersion: 1.3 },
	'n8n-nodes-base.whatsApp': { version: 2.5, fromNodeVersion: 1.2 },
};

/**
 * Returns the Form node version that sets the output keys of the custom form of this node.
 * Without an entry in `FORM_VERSION_OVERWRITE`, the legacy version is used: the node version.
 */
export function getCustomFormFieldsVersion(node: Pick<INode, 'type' | 'typeVersion'>): number {
	const formVersion = FORM_VERSION_OVERWRITE[node.type];
	if (formVersion && node.typeVersion >= formVersion.fromNodeVersion) {
		return formVersion.version;
	}
	return node.typeVersion;
}

type DisplayRules = NonNullable<IDisplayOptions['show']>;

function withoutVersionRule(rules?: DisplayRules): DisplayRules | undefined {
	if (!rules) return undefined;
	const { '@version': _version, ...rest } = rules;
	return Object.keys(rest).length ? rest : undefined;
}

function isShownForFormVersion(displayOptions: IDisplayOptions | undefined, formVersion: number) {
	const show = displayOptions?.show?.['@version'];
	const hide = displayOptions?.hide?.['@version'];
	if (show && !checkConditions(show, [formVersion])) return false;
	if (hide && checkConditions(hide, [formVersion])) return false;
	return true;
}

const isPropertyCollection = (
	option: INodePropertyOptions | INodeProperties | INodePropertyCollection,
): option is INodePropertyCollection => 'values' in option;

const isNodeProperty = (
	option: INodePropertyOptions | INodeProperties | INodePropertyCollection,
): option is INodeProperties => 'type' in option && 'displayName' in option;

/**
 * Applies the `@version` conditions of the given properties for a fixed Form node version,
 * so that the result does not depend on the version of the host node.
 */
export function resolveFormVersionConditions(
	properties: INodeProperties[],
	formVersion: number,
): INodeProperties[] {
	return properties
		.filter((property) => isShownForFormVersion(property.displayOptions, formVersion))
		.map((property) => {
			const resolved: INodeProperties = { ...property };

			if (property.displayOptions) {
				const { show, hide, ...otherOptions } = property.displayOptions;
				const displayOptions: IDisplayOptions = { ...otherOptions };
				const resolvedShow = withoutVersionRule(show);
				const resolvedHide = withoutVersionRule(hide);
				if (resolvedShow) displayOptions.show = resolvedShow;
				if (resolvedHide) displayOptions.hide = resolvedHide;

				if (Object.keys(displayOptions).length) {
					resolved.displayOptions = displayOptions;
				} else {
					delete resolved.displayOptions;
				}
			}

			const options: Array<INodePropertyOptions | INodeProperties | INodePropertyCollection> =
				property.options ?? [];
			if (options.length && options.every(isPropertyCollection)) {
				resolved.options = options.map((collection) => ({
					...collection,
					values: resolveFormVersionConditions(collection.values, formVersion),
				}));
			} else if (options.length && options.every(isNodeProperty)) {
				resolved.options = resolveFormVersionConditions(options, formVersion);
			}

			return resolved;
		});
}

/**
 * Returns the form element properties of the Custom Form response type. From
 * `formVersion.fromNodeVersion`, the host node shows the form elements of `formVersion.version`.
 * Older node versions keep the form elements that they showed before. When `formVersion` is
 * undefined, the legacy version is used: the `@version` conditions check the node version.
 */
function getCustomFormProperties(formVersion?: FormVersion): INodeProperties[] {
	if (formVersion === undefined) return formFieldsProperties;

	// The legacy copy uses `hide`, because its `show` rules already contain `@version`.
	const fromVersionCondition = {
		'@version': [{ _cnd: { gte: formVersion.fromNodeVersion } }],
	};
	return [
		...updateDisplayOptions({ hide: fromVersionCondition }, formFieldsProperties),
		...updateDisplayOptions(
			{ show: fromVersionCondition },
			resolveFormVersionConditions(formFieldsProperties, formVersion.version),
		),
	];
}

// Operation Properties ----------------------------------------------------------
export function getSendAndWaitProperties(
	targetProperties: INodeProperties[],
	resource: string | null = 'message',
	additionalProperties: INodeProperties[] = [],
	options?: {
		noButtonStyle?: boolean;
		defaultApproveLabel?: string;
		defaultDisapproveLabel?: string;
		extraOptions?: INodeProperties[];
		/**
		 * The Form node version that the Custom Form response type uses, and the first host node
		 * version that uses it. Set it from `FORM_VERSION_OVERWRITE`. When it is undefined, the
		 * legacy version is used: the `@version` conditions check the host node version.
		 */
		formVersion?: FormVersion;
	},
): INodeProperties[] {
	const buttonStyle: INodeProperties = {
		displayName: 'Button Style',
		name: 'buttonStyle',
		type: 'options',
		default: 'primary',
		options: [
			{
				name: 'Primary',
				value: 'primary',
			},
			{
				name: 'Secondary',
				value: 'secondary',
			},
		],
	};
	const approvalOptionsValues = [
		{
			displayName: 'Type of Approval',
			name: 'approvalType',
			type: 'options',
			placeholder: 'Add option',
			default: 'single',
			options: [
				{
					name: 'Approve Only',
					value: 'single',
				},
				{
					name: 'Approve and Disapprove',
					value: 'double',
				},
			],
		},
		{
			displayName: 'Approve Button Label',
			name: 'approveLabel',
			type: 'string',
			default: options?.defaultApproveLabel || 'Approve',
			displayOptions: {
				show: {
					approvalType: ['single', 'double'],
				},
			},
		},
		...[
			options?.noButtonStyle
				? ({} as INodeProperties)
				: {
						...buttonStyle,
						displayName: 'Approve Button Style',
						name: 'buttonApprovalStyle',
						displayOptions: {
							show: {
								approvalType: ['single', 'double'],
							},
						},
					},
		],
		{
			displayName: 'Disapprove Button Label',
			name: 'disapproveLabel',
			type: 'string',
			default: options?.defaultDisapproveLabel || 'Decline',
			displayOptions: {
				show: {
					approvalType: ['double'],
				},
			},
		},
		...[
			options?.noButtonStyle
				? ({} as INodeProperties)
				: {
						...buttonStyle,
						displayName: 'Disapprove Button Style',
						name: 'buttonDisapprovalStyle',
						default: 'secondary',
						displayOptions: {
							show: {
								approvalType: ['double'],
							},
						},
					},
		],
	].filter((p) => Object.keys(p).length) as INodeProperties[];

	const sendAndWait: INodeProperties[] = [
		...targetProperties,
		{
			displayName: 'Subject',
			name: 'subject',
			type: 'string',
			default: '',
			required: true,
			placeholder: 'e.g. Approval required',
		},
		{
			displayName: 'Message',
			name: 'message',
			type: 'string',
			default: '',
			required: true,
			typeOptions: {
				rows: 4,
			},
		},
		{
			displayName: 'Response Type',
			name: 'responseType',
			type: 'options',
			default: 'approval',
			options: [
				{
					name: 'Approval',
					value: 'approval',
					description: 'User can approve/disapprove from within the message',
				},
				{
					name: 'Free Text',
					value: 'freeText',
					description: 'User can submit a response via a form',
				},
				{
					name: 'Custom Form',
					value: 'customForm',
					description: 'User can submit a response via a custom form',
				},
			],
		},
		...updateDisplayOptions(
			{
				show: {
					responseType: ['customForm'],
				},
			},
			getCustomFormProperties(options?.formVersion),
		),

		{
			displayName: 'Approval Options',
			name: 'approvalOptions',
			type: 'fixedCollection',
			placeholder: 'Add option',
			default: {},
			options: [
				{
					displayName: 'Values',
					name: 'values',
					values: approvalOptionsValues,
				},
			],
			displayOptions: {
				show: {
					responseType: ['approval'],
				},
			},
		},
		// Advanced-HITL nodes (Slack, Telegram) render these as a section right before "Options".
		...additionalProperties,
		{
			displayName: 'Options',
			name: 'options',
			type: 'collection',
			placeholder: 'Add option',
			default: {},
			options: [limitWaitTimeOption, appendAttributionOption, ...(options?.extraOptions ?? [])],
			displayOptions: {
				show: {
					responseType: ['approval'],
				},
			},
		},
		{
			displayName: 'Options',
			name: 'options',
			type: 'collection',
			placeholder: 'Add option',
			default: {},
			options: [
				{
					displayName: 'Message Button Label',
					name: 'messageButtonLabel',
					type: 'string',
					default: 'Respond',
				},
				{
					displayName: 'Response Form Title',
					name: 'responseFormTitle',
					description: 'Title of the form that the user can access to provide their response',
					type: 'string',
					default: '',
				},
				{
					displayName: 'Response Form Description',
					name: 'responseFormDescription',
					description: 'Description of the form that the user can access to provide their response',
					type: 'string',
					default: '',
				},
				{
					displayName: 'Response Form Button Label',
					name: 'responseFormButtonLabel',
					type: 'string',
					default: 'Submit',
				},
				{
					displayName: 'Response Form Custom Styling',
					name: 'responseFormCustomCss',
					type: 'string',
					typeOptions: {
						rows: 10,
						editor: 'cssEditor',
					},
					default: cssVariables.trim(),
					description: 'Override default styling of the response form with CSS',
				},
				limitWaitTimeOption,
				appendAttributionOption,
				...(options?.extraOptions ?? []),
			],
			displayOptions: {
				show: {
					responseType: ['freeText', 'customForm'],
				},
			},
		},
	];

	return updateDisplayOptions(
		{
			show: {
				...(resource ? { resource: [resource] } : {}),
				operation: [SEND_AND_WAIT_OPERATION],
			},
		},
		sendAndWait,
	);
}

// Webhook Function --------------------------------------------------------------
const getFormResponseCustomizations = (context: IWebhookFunctions) => {
	const message = context.getNodeParameter('message', '') as string;
	const options = context.getNodeParameter('options', {}) as FormResponseTypeOptions;

	let formTitle = '';
	if (options.responseFormTitle) {
		formTitle = options.responseFormTitle;
	}

	let formDescription = message;
	if (options.responseFormDescription) {
		formDescription = options.responseFormDescription;
	}
	formDescription = formDescription.replace(/\\n/g, '\n').replace(/<br>/g, '\n');

	let buttonLabel = 'Submit';
	if (options.responseFormButtonLabel) {
		buttonLabel = options.responseFormButtonLabel;
	}

	return {
		formTitle,
		formDescription,
		buttonLabel,
		customCss: options.responseFormCustomCss,
	};
};

// Block requests from Microsoft Preview Service to prevent accidental
// approval/disapproval when sending links in Teams
const isMicrosoftPreviewService = (userAgent?: string) => {
	// The request that the Preview Service makes when the message is sent in
	// Teams does not have a user-agent header
	if (!userAgent) {
		return true;
	}

	userAgent = userAgent.toLowerCase();
	// The request that the Preview Service makes when the link is pasted in
	// Teams does have a user-agent header that can be used to identify it
	return ['teams', 'skype', 'preview'].some((str) => userAgent.includes(str));
};

export async function sendAndWaitWebhook(this: IWebhookFunctions) {
	const method = this.getRequestObject().method;
	const res = this.getResponseObject();
	const req = this.getRequestObject();

	const responseType = this.getNodeParameter('responseType', 'approval') as
		| 'approval'
		| 'freeText'
		| 'customForm';

	if (
		responseType === 'approval' &&
		(isbot(req.headers['user-agent']) || isMicrosoftPreviewService(req.headers['user-agent']))
	) {
		res.send('');
		return { noWebhookResponse: true };
	}

	if (responseType === 'freeText') {
		if (method === 'GET') {
			const { formTitle, formDescription, buttonLabel, customCss } =
				getFormResponseCustomizations(this);

			const data = prepareFormData({
				formTitle,
				formDescription,
				formSubmittedHeader: 'Got it, thanks',
				formSubmittedText: 'This page can be closed now',
				buttonLabel,
				redirectUrl: undefined,
				formFields: [
					{
						fieldLabel: 'Response',
						fieldType: 'textarea',
						requiredField: true,
					},
				],
				testRun: false,
				query: {},
				customCss,
			});

			if (!isFormHtmlSandboxingDisabled()) {
				res.setHeader('Content-Security-Policy', getHtmlSandboxCSP());
			} else {
				// The waiting-webhook route sets the webhook sandbox before this page renders.
				res.removeHeader('Content-Security-Policy');
			}
			res.render('form-trigger', data);

			return {
				noWebhookResponse: true,
			};
		}
		if (method === 'POST') {
			const data = this.getBodyData().data as IDataObject;

			return {
				webhookResponse: ACTION_RECORDED_PAGE,
				workflowData: [
					[
						{
							json: {
								data: {
									text: data[INPUT_FIELD_IDENTIFIER],
									respondedAt: new Date().toISOString(),
								},
							},
						},
					],
				],
			};
		}
	}

	if (responseType === 'customForm') {
		const defineForm = this.getNodeParameter('defineForm', 'fields') as 'fields' | 'json';
		let fields: FormFieldsParameter = [];

		if (defineForm === 'json') {
			fields = parseFormFields(this, {
				defineForm: 'json',
				fieldsParameterName: 'jsonOutput',
			});
		} else {
			fields = parseFormFields(this, {
				defineForm: 'fields',
				fieldsParameterName: 'formFields.values',
			});
		}

		if (method === 'GET') {
			const { formTitle, formDescription, buttonLabel, customCss } =
				getFormResponseCustomizations(this);

			fields = prepareFormFields(fields);

			const data = prepareFormData({
				formTitle,
				formDescription,
				formSubmittedHeader: 'Got it, thanks',
				formSubmittedText: 'This page can be closed now',
				buttonLabel,
				redirectUrl: undefined,
				formFields: fields,
				testRun: false,
				query: {},
				customCss,
			});

			if (!isFormHtmlSandboxingDisabled()) {
				res.setHeader('Content-Security-Policy', getHtmlSandboxCSP());
			} else {
				// The waiting-webhook route sets the webhook sandbox before this page renders.
				res.removeHeader('Content-Security-Policy');
			}
			res.render('form-trigger', data);

			return {
				noWebhookResponse: true,
			};
		}
		if (method === 'POST') {
			const returnItem = await prepareFormReturnItem(
				this,
				fields,
				'production',
				true,
				undefined,
				getCustomFormFieldsVersion(this.getNode()),
			);
			const json = returnItem.json;

			delete json.submittedAt;
			delete json.formMode;

			// respondedAt is applied last so a form field of the same name can't override
			// the server-set response timestamp.
			returnItem.json = { data: { ...json, respondedAt: new Date().toISOString() } };

			return {
				webhookResponse: ACTION_RECORDED_PAGE,
				workflowData: [[returnItem]],
			};
		}
	}

	const query = req.query as { approved: 'false' | 'true' };
	const approved = query.approved === 'true';
	return {
		webhookResponse: ACTION_RECORDED_PAGE,
		workflowData: [[{ json: { data: { approved, respondedAt: new Date().toISOString() } } }]],
	};
}

// Send and Wait Config -----------------------------------------------------------

// The response form is only built when it is requested, from data that may no longer resolve
// by then. Parse it here, exactly as the webhook will, so a form that cannot be built fails
// the node instead of sending a message with a link that can never render.
function validateCustomFormFields(context: IExecuteFunctions) {
	const defineForm = context.getNodeParameter('defineForm', 0, 'fields') as 'fields' | 'json';
	// The 'fields' branch has nothing that needs to be validated
	if (defineForm !== 'json') return;

	const getJsonOutput = () =>
		context.getNodeParameter('jsonOutput', 0, '', {
			rawExpressions: true,
		}) as string;
	parseJsonFormFields(context, getJsonOutput);
}

export function getSendAndWaitConfig(context: IExecuteFunctions): SendAndWaitConfig {
	const message = escapeHtml((context.getNodeParameter('message', 0, '') as string).trim())
		.replace(/\\n/g, '\n')
		.replace(/<br>/g, '\n');
	const subject = escapeHtml(context.getNodeParameter('subject', 0, '') as string);
	const approvalOptions = context.getNodeParameter('approvalOptions.values', 0, {}) as {
		approvalType?: 'single' | 'double';
		approveLabel?: string;
		buttonApprovalStyle?: string;
		disapproveLabel?: string;
		buttonDisapprovalStyle?: string;
	};

	const options = context.getNodeParameter('options', 0, {});

	const config: SendAndWaitConfig = {
		title: subject,
		message,
		options: [],
		appendAttribution: options?.appendAttribution as boolean,
	};

	const responseType = context.getNodeParameter('responseType', 0, 'approval') as string;

	if (responseType === 'customForm') {
		validateCustomFormFields(context);
	}

	const approvedSignedResumeUrl = context.getSignedResumeUrl({ approved: 'true' });

	if (responseType === 'freeText' || responseType === 'customForm') {
		const label = context.getNodeParameter('options.messageButtonLabel', 0, 'Respond') as string;
		config.options.push({
			label,
			url: approvedSignedResumeUrl,
			style: 'primary',
			approved: true,
		});
	} else if (approvalOptions.approvalType === 'double') {
		const approveLabel = escapeHtml(approvalOptions.approveLabel || 'Approve');
		const buttonApprovalStyle = approvalOptions.buttonApprovalStyle || 'primary';
		const disapproveLabel = escapeHtml(approvalOptions.disapproveLabel || 'Disapprove');
		const buttonDisapprovalStyle = approvalOptions.buttonDisapprovalStyle || 'secondary';
		const disapprovedSignedResumeUrl = context.getSignedResumeUrl({ approved: 'false' });

		config.options.push({
			label: disapproveLabel,
			url: disapprovedSignedResumeUrl,
			style: buttonDisapprovalStyle,
			approved: false,
		});
		config.options.push({
			label: approveLabel,
			url: approvedSignedResumeUrl,
			style: buttonApprovalStyle,
			approved: true,
		});
	} else {
		const label = escapeHtml(approvalOptions.approveLabel || 'Approve');
		const style = approvalOptions.buttonApprovalStyle || 'primary';
		config.options.push({
			label,
			url: approvedSignedResumeUrl,
			style,
			approved: true,
		});
	}

	return config;
}

export function createButton(url: string, label: string, style: string) {
	let buttonStyle = BUTTON_STYLE_PRIMARY;
	if (style === 'secondary') {
		buttonStyle = BUTTON_STYLE_SECONDARY;
	}
	return `<a href="${url}" target="_blank" style="${buttonStyle}">${label}</a>`;
}

export function createEmail(context: IExecuteFunctions) {
	const to = (context.getNodeParameter('sendTo', 0, '') as string).trim();
	const config = getSendAndWaitConfig(context);

	if (to.indexOf('@') === -1 || (to.match(/@/g) || []).length > 1) {
		const description = `The email address '${to}' in the 'To' field isn't valid or contains multiple addresses. Please provide only a single email address.`;
		throw new NodeOperationError(context.getNode(), 'Invalid email address', {
			description,
			itemIndex: 0,
		});
	}

	const buttons: string[] = [];
	for (const option of config.options) {
		buttons.push(createButton(option.url, option.label, option.style));
	}
	let emailBody: string;
	if (config.appendAttribution !== false) {
		const instanceId = context.getInstanceId();
		emailBody = createEmailBodyWithN8nAttribution(config.message, buttons.join('\n'), instanceId);
	} else {
		emailBody = createEmailBodyWithoutN8nAttribution(config.message, buttons.join('\n'));
	}

	const email: IEmail = {
		to,
		subject: config.title,
		body: '',
		htmlBody: emailBody,
	};

	return email;
}

const sendAndWaitWaitingTooltip = (parameters: { operation: string }) => {
	if (parameters?.operation === 'sendAndWait') {
		return "Execution will continue after the user's response";
	}
	return '';
};

export const SEND_AND_WAIT_WAITING_TOOLTIP = `={{ (${sendAndWaitWaitingTooltip})($parameter) }}`;
