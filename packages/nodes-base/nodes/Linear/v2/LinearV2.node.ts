import type {
	ICredentialDataDecryptedObject,
	ICredentialsDecrypted,
	ICredentialTestFunctions,
	IExecuteFunctions,
	INodeCredentialTestResult,
	INodeExecutionData,
	INodeType,
	INodeTypeBaseDescription,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import { buildProperties, router } from './engine';
import { listSearch, loadOptions } from './methods';
import { customer, customerNeed } from './resources/customer';
import { attachment, comment, issue, issueRelation } from './resources/issue';
import { initiative, project, projectMilestone, projectUpdate } from './resources/project';
import {
	cycle,
	document,
	label,
	release,
	team,
	teamMembership,
	user,
	view,
	workflowState,
} from './resources/workspace';
import { validateCredentials } from '../GenericFunctions';

export const resources = [
	attachment,
	comment,
	customer,
	customerNeed,
	cycle,
	document,
	initiative,
	issue,
	issueRelation,
	label,
	project,
	projectMilestone,
	projectUpdate,
	release,
	team,
	teamMembership,
	user,
	view,
	workflowState,
];

export class LinearV2 implements INodeType {
	description: INodeTypeDescription;

	constructor(baseDescription: INodeTypeBaseDescription) {
		this.description = {
			...baseDescription,
			version: 2,
			subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
			defaults: { name: 'Linear' },
			usableAsTool: true,
			inputs: [NodeConnectionTypes.Main],
			outputs: [NodeConnectionTypes.Main],
			credentials: [
				{
					name: 'linearApi',
					required: true,
					testedBy: 'linearApiTest',
					displayOptions: { show: { authentication: ['apiToken'] } },
				},
				{
					name: 'linearOAuth2Api',
					required: true,
					displayOptions: { show: { authentication: ['oAuth2'] } },
				},
				{
					name: 'linearClientCredentialsOAuth2Api',
					required: true,
					displayOptions: { show: { authentication: ['clientCredentials'] } },
				},
			],
			properties: [
				{
					displayName: 'Authentication',
					name: 'authentication',
					type: 'options',
					options: [
						{ name: 'API Token', value: 'apiToken' },
						{
							name: 'Client Credentials',
							value: 'clientCredentials',
							description:
								'Server-to-server token that acts as the application. The Linear Trigger does not support it.',
						},
						{ name: 'OAuth2', value: 'oAuth2' },
					],
					default: 'apiToken',
				},
				...buildProperties(resources),
			],
		};
	}

	methods = {
		credentialTest: {
			async linearApiTest(
				this: ICredentialTestFunctions,
				credential: ICredentialsDecrypted,
			): Promise<INodeCredentialTestResult> {
				try {
					await validateCredentials.call(this, credential.data as ICredentialDataDecryptedObject);
				} catch (error) {
					const apiErrors = (
						error as { error?: { errors?: Array<{ extensions?: { code?: string } }> } }
					)?.error?.errors;
					if (apiErrors?.some((e) => e?.extensions?.code === 'AUTHENTICATION_ERROR')) {
						return {
							status: 'Error',
							message: 'The security token included in the request is invalid',
						};
					}
					throw error;
				}
				return { status: 'OK', message: 'Connection successful!' };
			},
		},
		loadOptions,
		listSearch,
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		return await router.call(this, resources);
	}
}
