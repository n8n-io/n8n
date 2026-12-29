import {
	NodeConnectionTypes,
	type INodeProperties,
	type INodeType,
	type INodeTypeBaseDescription,
	type INodeTypeDescription,
} from 'n8n-workflow';

import { N8N_CLIENT_HEADER, N8N_CLIENT_N8N_NODE } from '@n8n/constants';
import { getTeamProjects } from '../shared/Projects';
import {
	getAllRoles,
	getCustomRoles,
	getGlobalRoles,
	getProjectRoles,
	getReassignmentRoles,
	getRoleMappingRuleRoles,
	getRoleScopes,
} from '../shared/Roles';
import { searchWorkflows } from '../shared/WorkflowLocator';
import { sendArrayBodyAsJson, splitArrayResponse } from './ArrayPayloads';
import { publicApiErrorRouting } from './PublicApiError';
import { properties } from './generated/properties.generated';

const resourceRouting = {
	...publicApiErrorRouting,
	send: { preSend: [sendArrayBodyAsJson] },
	output: {
		postReceive: [...(publicApiErrorRouting.output?.postReceive ?? []), splitArrayResponse],
	},
};

const withResourceRouting = (property: INodeProperties): INodeProperties =>
	property.name === 'resource' ? { ...property, routing: resourceRouting } : property;

export class N8nV2 implements INodeType {
	description: INodeTypeDescription;

	methods = {
		listSearch: { searchWorkflows },
		loadOptions: {
			getAllRoles,
			getCustomRoles,
			getGlobalRoles,
			getProjectRoles,
			getReassignmentRoles,
			getRoleMappingRuleRoles,
			getRoleScopes,
			getTeamProjects,
		},
	};

	constructor(baseDescription: INodeTypeBaseDescription) {
		this.description = {
			...baseDescription,
			version: 2,
			defaults: {
				name: 'n8n',
			},
			inputs: [NodeConnectionTypes.Main],
			outputs: [NodeConnectionTypes.Main],
			credentials: [
				{
					name: 'n8nApi',
					required: true,
				},
			],
			requestDefaults: {
				baseURL:
					'={{ $credentials.baseUrl.replace(new RegExp("([^:])/{2,}", "g"), "$1/").replace(new RegExp("/+$"), "") }}',
				headers: {
					Accept: 'application/json',
					'Content-Type': 'application/json',
					[N8N_CLIENT_HEADER]: N8N_CLIENT_N8N_NODE,
				},
			},
			properties: properties.map(withResourceRouting),
		};
	}
}
