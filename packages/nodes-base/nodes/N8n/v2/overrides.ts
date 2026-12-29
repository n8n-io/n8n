import type { INodeProperties } from 'n8n-workflow';

import {
	LOGSTREAMING_CB_DEFAULT_FAILURE_WINDOW_MS,
	LOGSTREAMING_CB_DEFAULT_MAX_FAILURES,
} from '@n8n/constants';
import { workflowIdLocator } from '../shared/WorkflowLocator';

type Fields = Record<string, Partial<INodeProperties>>;

const REQUEST_BODY = 'body';

const projectRoleField: Partial<INodeProperties> = {
	displayName: 'Role Name or ID',
	type: 'options',
	typeOptions: { loadOptionsMethod: 'getProjectRoles' },
	default: 'project:viewer',
	description:
		'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
};

const aiPreferenceWriteScope: Partial<INodeProperties> = {
	default: 'user',
	noDataExpression: true,
};

const otelSettingsFields: Fields = {
	exporterTracingPath: { default: '/v1/traces' },
	exporterHeaders: { required: false },
	startupConnectivityTimeoutMs: { default: 2000 },
};

const parameterList = (item: string): Partial<INodeProperties> => ({
	type: 'fixedCollection',
	typeOptions: { multipleValues: true },
	placeholder: `Add ${item}`,
	default: { parameters: [] },
	options: [
		{
			name: 'parameters',
			displayName: item,
			values: [
				{ displayName: 'Name', name: 'name', type: 'string', default: '' },
				{ displayName: 'Value', name: 'value', type: 'string', default: '' },
			],
		},
	],
});

const logStreamingDestinationFields: Fields = {
	subscribedEvents: {
		hint: 'For example ["*"] for all events, or ["n8n.workflow", "n8n.audit"] for these groups',
	},
	maxFailures: { default: LOGSTREAMING_CB_DEFAULT_MAX_FAILURES },
	failureWindow: { default: LOGSTREAMING_CB_DEFAULT_FAILURE_WINDOW_MS },
	method: { default: 'POST' },
	specifyHeaders: { default: 'keypair', displayOptions: { show: { sendHeaders: [true] } } },
	headerParameters: {
		...parameterList('Header'),
		displayOptions: { show: { sendHeaders: [true], specifyHeaders: ['keypair'] } },
	},
	jsonHeaders: {
		displayName: 'JSON Headers',
		type: 'json',
		default: '{}',
		hint: 'For example {"Authorization": "Bearer YOUR_TOKEN"}',
		displayOptions: { show: { sendHeaders: [true], specifyHeaders: ['json'] } },
	},
	specifyQuery: { default: 'keypair', displayOptions: { show: { sendQuery: [true] } } },
	queryParameters: {
		...parameterList('Query Parameter'),
		displayOptions: { show: { sendQuery: [true], specifyQuery: ['keypair'] } },
	},
	jsonQuery: {
		displayName: 'JSON Query',
		type: 'json',
		default: '{}',
		hint: 'For example {"token": "YOUR_TOKEN"}',
		displayOptions: { show: { sendQuery: [true], specifyQuery: ['json'] } },
	},
	options: {
		displayName: 'HTTP Options',
		hint: 'For example {"timeout": 5000, "redirect": {"redirect": {"followRedirects": true, "maxRedirects": 3}}}',
	},
	port: { default: 514 },
	protocol: { default: 'udp' },
	facility: { default: 16 },
	app_name: { default: 'n8n' },
	tlsCa: { typeOptions: { rows: 4 } },
};

const logStreamingTopLevel = [
	'sendHeaders',
	'specifyHeaders',
	'headerParameters',
	'jsonHeaders',
	'sendQuery',
	'specifyQuery',
	'queryParameters',
	'jsonQuery',
];

const globalRoleField: Partial<INodeProperties> = {
	displayName: 'Role Name or ID',
	type: 'options',
	typeOptions: { loadOptionsMethod: 'getGlobalRoles' },
	default: 'global:member',
	description:
		'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
};

const customFieldsExclude = 'Custom fields are behind a feature flag; node support comes later';

const roleField = (typeOptions: INodeProperties['typeOptions']): Partial<INodeProperties> => ({
	displayName: 'Role Name or ID',
	type: 'options',
	typeOptions,
	default: '',
	description:
		'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
});

const customRoleField = roleField({ loadOptionsMethod: 'getCustomRoles' });

const roleScopesField = (typeParameter: string): Partial<INodeProperties> => ({
	displayName: 'Scope Names or IDs',
	type: 'multiOptions',
	typeOptions: {
		loadOptionsMethod: 'getRoleScopes',
		loadOptionsDependsOn: [typeParameter],
	},
	default: [],
	description:
		'Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
});

const teamProjectsField: Partial<INodeProperties> = {
	displayName: 'Project Names or IDs',
	type: 'multiOptions',
	typeOptions: { loadOptionsMethod: 'getTeamProjects' },
	default: [],
	description:
		'Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
};

// In a text field, the editor changes a text with double braces to an n8n expression. Then the node
// would evaluate $claims, but only the instance can evaluate it, at sign-in.
const claimExpressionField: Partial<INodeProperties> = {
	typeOptions: { editor: 'jsEditor', rows: 2 },
	hint: "Keep the double braces, for example {{ $claims.groups.includes('admins') }}",
};

interface Overrides {
	'*'?: { fields: Fields };
	[operationId: string]:
		| {
				exclude?: string;
				summary?: string;
				flatten?: string;
				pagination?: 'offset';
				splitItems?: true | string[];
				topLevel?: string[];
				eslintDisable?: string[];
				fields?: Fields;
				omitFields?: string[];
				default?: true;
		  }
		| undefined;
}

export const defaultResource = 'workflow';

export const overrides = {
	'*': {
		fields: {
			workflowId: workflowIdLocator,
			aiPreferenceId: { displayName: 'AI Preference ID' },
			idempotencyKey: {
				hint: 'Use the same key only to retry the same request, for example {{ $execution.id }}-{{ $runIndex }}-{{ $itemIndex }}',
			},
		},
	},

	archiveAgent: { exclude: 'Not reviewed yet' },
	createAgent: { exclude: 'Not reviewed yet' },
	deleteAgent: { exclude: 'Not reviewed yet' },
	getAgent: { exclude: 'Not reviewed yet' },
	getAgentVersion: { exclude: 'Not reviewed yet' },
	listAgentExecutions: { exclude: 'Not reviewed yet' },
	listAgentVersions: { exclude: 'Not reviewed yet' },
	listAgents: { exclude: 'Not reviewed yet' },
	publishAgent: { exclude: 'Not reviewed yet' },
	runAgent: { exclude: 'Not reviewed yet' },
	stopAgentExecution: { exclude: 'Not reviewed yet' },
	unarchiveAgent: { exclude: 'Not reviewed yet' },
	unpublishAgent: { exclude: 'Not reviewed yet' },
	updateAgent: { exclude: 'Not reviewed yet' },

	createAiPreference: { fields: { scope: aiPreferenceWriteScope } },
	listAiPreferences: { default: true, fields: { scope: { default: 'project' } } },
	updateAiPreference: { fields: { scope: aiPreferenceWriteScope } },

	generateAudit: {
		default: true,
		flatten: 'additionalOptions',
		fields: { daysAbandonedWorkflow: { default: 90 } },
	},

	getInstalledPackages: { exclude: 'Not reviewed yet' },
	installPackage: { exclude: 'Not reviewed yet' },
	uninstallPackage: { exclude: 'Not reviewed yet' },
	updatePackage: { exclude: 'Not reviewed yet' },

	getCredentials: { default: true },
	updateCredential: {
		fields: {
			isPartialData: { default: true },
			data: {
				hint: 'Replaces all stored data. To change only some keys, add Is Partial Data and turn it on.',
			},
		},
	},

	createCredentialTypePolicyDocument: { exclude: 'Preview API' },
	deleteCredentialTypePolicyDocument: { exclude: 'Preview API' },
	getCredentialTypeInstancePolicy: { exclude: 'Preview API' },
	getCredentialTypePolicyAttachments: { exclude: 'Preview API' },
	getCredentialTypePolicyDocument: { exclude: 'Preview API' },
	getCredentialTypeProjectPolicy: { exclude: 'Preview API' },
	listCredentialTypePolicyDocuments: { exclude: 'Preview API' },
	putCredentialTypeInstancePolicy: { exclude: 'Preview API' },
	putCredentialTypeProjectPolicy: { exclude: 'Preview API' },
	replaceCredentialTypePolicyAttachments: { exclude: 'Preview API' },
	updateCredentialTypePolicyDocument: { exclude: 'Preview API' },

	createCustomField: { exclude: customFieldsExclude },
	deleteCustomField: { exclude: customFieldsExclude },
	getCustomField: { exclude: customFieldsExclude },
	listCustomFields: { exclude: customFieldsExclude },
	updateCustomField: { exclude: customFieldsExclude },

	listDataTables: { default: true },

	getDiscover: { exclude: 'Not reviewed yet' },

	getTestRuns: {
		default: true,
		fields: { status: { default: 'completed' } },
	},

	getExecution: { fields: { redactExecutionData: { default: true } } },
	getExecutions: {
		default: true,
		fields: { redactExecutionData: { default: true }, status: { default: 'success' } },
	},
	updateExecutionTags: {
		fields: {
			[REQUEST_BODY]: {
				displayName: 'Tags',
				hint: 'Replaces all tags of the execution, for example [{"id": "2tUt1wbLX592XDdX"}]',
			},
		},
	},

	assignExecutionLimitPolicyProjects: { exclude: 'Preview API' },
	createExecutionLimitPolicy: { exclude: 'Preview API' },
	deleteExecutionLimitPolicy: { exclude: 'Preview API' },
	deleteExecutionLimitScopePolicy: { exclude: 'Preview API' },
	deleteProjectExecutionLimit: { exclude: 'Preview API' },
	duplicateExecutionLimitPolicy: { exclude: 'Preview API' },
	getExecutionLimitPolicy: { exclude: 'Preview API' },
	getExecutionLimitScopePolicy: { exclude: 'Preview API' },
	getInstanceExecutionLimit: { exclude: 'Preview API' },
	getInstanceExecutionUsage: { exclude: 'Preview API' },
	getProjectExecutionLimit: { exclude: 'Preview API' },
	getProjectExecutionUsage: { exclude: 'Preview API' },
	listExecutionLimitPolicies: { exclude: 'Preview API' },
	listExecutionLimitPolicyProjects: { exclude: 'Preview API' },
	listProjectExecutionUsage: { exclude: 'Preview API' },
	putExecutionLimitScopePolicy: { exclude: 'Preview API' },
	putInstanceExecutionLimit: { exclude: 'Preview API' },
	putProjectExecutionLimit: { exclude: 'Preview API' },
	unassignExecutionLimitPolicyProjects: { exclude: 'Preview API' },
	updateExecutionLimitPolicy: { exclude: 'Preview API' },

	listFolders: {
		default: true,
		pagination: 'offset',
		eslintDisable: ['n8n-nodes-base/node-param-description-miscased-id'],
		fields: {
			take: { default: 100 },
			select: { placeholder: '["name","workflowCount"]' },
		},
	},

	getInsightsSummary: { exclude: 'Not reviewed yet' },

	createLogStreamingDestination: {
		flatten: 'circuitBreaker',
		topLevel: logStreamingTopLevel,
		eslintDisable: ['n8n-nodes-base/node-param-description-miscased-json'],
		fields: logStreamingDestinationFields,
	},
	getLogStreamingDestinations: { default: true, splitItems: true },
	updateLogStreamingDestination: {
		flatten: 'circuitBreaker',
		topLevel: [
			...logStreamingTopLevel,
			'label',
			'enabled',
			'subscribedEvents',
			'anonymizeAuditMessages',
			'maxFailures',
			'failureWindow',
			'method',
			'options',
			'port',
			'protocol',
			'facility',
			'app_name',
			'tlsCa',
		],
		fields: {
			...logStreamingDestinationFields,
			label: { required: true },
			options: { ...logStreamingDestinationFields.options, name: 'httpOptions' },
			tlsCa: {
				...logStreamingDestinationFields.tlsCa,
				displayOptions: { show: { protocol: ['tls'] } },
			},
		},
	},

	exportPackage: { exclude: 'Beta API' },
	importPackage: { exclude: 'Beta API' },
	importPackageSelection: { exclude: 'Beta API' },

	createNodeTypePolicyDocument: { exclude: 'Preview API' },
	deleteNodeTypePolicyDocument: { exclude: 'Preview API' },
	getNodeTypeInstancePolicy: { exclude: 'Preview API' },
	getNodeTypePolicyAttachments: { exclude: 'Preview API' },
	getNodeTypePolicyDocument: { exclude: 'Preview API' },
	getNodeTypeProjectPolicy: { exclude: 'Preview API' },
	listNodeTypePolicyDocuments: { exclude: 'Preview API' },
	putNodeTypeInstancePolicy: { exclude: 'Preview API' },
	putNodeTypeProjectPolicy: { exclude: 'Preview API' },
	replaceNodeTypePolicyAttachments: { exclude: 'Preview API' },
	updateNodeTypePolicyDocument: { exclude: 'Preview API' },

	addUsersToProject: { flatten: 'relations', fields: { role: projectRoleField } },
	changeUserRoleInProject: { fields: { role: projectRoleField } },
	getProjects: { default: true },

	addProjectToPromotionEnvironment: { exclude: 'Beta API' },
	applyPackage: { exclude: 'Beta API' },
	applyProjectSelection: { exclude: 'Beta API' },
	connectPromotionCheckout: { exclude: 'Beta API' },
	continueApplyPackage: { exclude: 'Beta API' },
	continueApplyProjectSelection: { exclude: 'Beta API' },
	createPromotionEnvironment: { exclude: 'Beta API' },
	createPromotionProvider: { exclude: 'Beta API' },
	deletePromotionEnvironment: { exclude: 'Beta API' },
	deletePromotionProvider: { exclude: 'Beta API' },
	disconnectPromotionCheckout: { exclude: 'Beta API' },
	getInstanceApplyChangeDetails: { exclude: 'Beta API' },
	getInstanceApplyChanges: { exclude: 'Beta API' },
	getPromoteCheck: { exclude: 'Beta API' },
	getPromotionChangeDetails: { exclude: 'Beta API' },
	getPromotionChanges: { exclude: 'Beta API' },
	getPromotionEnvironment: { exclude: 'Beta API' },
	getPromotionEnvironmentMissingProjects: { exclude: 'Beta API' },
	getPromotionEnvironmentProjects: { exclude: 'Beta API' },
	getPromotionEnvironmentApplyPackageProjects: { exclude: 'Beta API' },
	getPromotionEnvironments: { exclude: 'Beta API' },
	getPromotionProvider: { exclude: 'Beta API' },
	getPromotionProviderRepositories: { exclude: 'Beta API' },
	getPromotionProviderRepositoryBranches: { exclude: 'Beta API' },
	getPromotionProviders: { exclude: 'Beta API' },
	getPromotionReview: { exclude: 'Beta API' },
	getPromotionReviews: { exclude: 'Beta API' },
	getPromotionSettings: { exclude: 'Beta API' },
	promotePackage: { exclude: 'Beta API' },
	promoteProjectSelection: { exclude: 'Beta API' },
	removeProjectFromPromotionEnvironment: { exclude: 'Beta API' },
	updatePromotionEnvironment: { exclude: 'Beta API' },
	updatePromotionProvider: { exclude: 'Beta API' },
	updatePromotionSettings: { exclude: 'Beta API' },

	createRole: { fields: { scopes: { ...roleScopesField('roleType'), required: false } } },
	deleteRole: {
		fields: {
			roleSlug: customRoleField,
			reassignRoleSlug: {
				...globalRoleField,
				displayName: 'Reassign Users to Role Name or ID',
				typeOptions: {
					loadOptionsMethod: 'getReassignmentRoles',
					loadOptionsDependsOn: ['roleSlug'],
				},
				hint: 'Only for a global role. The API key also needs the user:changeRole scope.',
			},
		},
	},
	getAllRoles: {
		default: true,
		splitItems: ['global', 'project'],
		fields: { withUsageCount: { default: true } },
	},
	getRole: {
		fields: {
			roleSlug: roleField({ loadOptionsMethod: 'getAllRoles' }),
			withUsageCount: { default: true },
		},
	},
	updateRole: {
		fields: {
			roleSlug: customRoleField,
			description: { required: false, hint: 'Leave empty to remove the current description' },
			scopes: {
				...roleScopesField('roleSlug'),
				hint: 'Replaces all scopes of the role',
			},
		},
	},

	createRoleMappingRule: {
		topLevel: ['projectIds'],
		fields: {
			expression: claimExpressionField,
			role: roleField({
				loadOptionsMethod: 'getRoleMappingRuleRoles',
				loadOptionsDependsOn: ['type'],
			}),
			projectIds: {
				...teamProjectsField,
				required: true,
				displayOptions: { show: { type: ['project'] } },
			},
		},
	},
	getRoleMappingRules: { default: true, fields: { type: { default: 'instance' } } },
	updateRoleMappingRule: {
		fields: {
			expression: claimExpressionField,
			role: roleField({ loadOptionsMethod: 'getRoleMappingRuleRoles' }),
			projectIds: {
				...teamProjectsField,
				hint: 'Only for a project rule. Replaces all projects of the rule.',
			},
		},
	},

	getSecurityPolicy: { default: true },
	updateSecurityPolicy: {
		flatten: 'redactionEnforcement',
		fields: {
			personalSpacePublishing: { default: true },
			personalSpaceSharing: { default: true },
			floor: { displayName: 'Redaction Enforcement Floor' },
		},
	},

	getLdapConfiguration: { exclude: 'Not reviewed yet' },
	getLdapSync: { exclude: 'Not reviewed yet' },
	runLdapSync: { exclude: 'Not reviewed yet' },
	updateLdapConfiguration: { exclude: 'Not reviewed yet' },

	getOtelSettings: {
		default: true,
		eslintDisable: ['n8n-nodes-base/node-param-description-miscased-id'],
	},
	testOtelTrace: { fields: otelSettingsFields },
	updateOtelSettings: {
		fields: {
			...otelSettingsFields,
			tracesSampleRate: { default: 1 },
			includeNodeSpans: { default: true },
			injectOutbound: { default: true },
			productionExecutionsOnly: { default: true },
		},
	},

	getRateLimitSettings: { default: true },
	updateRateLimitSettings: {
		fields: {
			globalReadLimit: { default: 1200 },
			globalReadWindowSeconds: { default: 60 },
			globalWriteLimit: { default: 600 },
			globalWriteWindowSeconds: { default: 60 },
			endpointReadLimit: { default: 1000 },
			endpointReadWindowSeconds: { default: 60 },
			endpointWriteLimit: { default: 500 },
			endpointWriteWindowSeconds: { default: 60 },
		},
	},

	getOidcConfiguration: { exclude: 'Not reviewed yet' },
	setOidcConfiguration: { exclude: 'Not reviewed yet' },

	getSamlConfiguration: { exclude: 'Not reviewed yet' },
	updateSamlConfiguration: { exclude: 'Not reviewed yet' },

	createSkill: { exclude: 'Not reviewed yet' },
	deleteSkill: { exclude: 'Not reviewed yet' },
	getSkill: { exclude: 'Not reviewed yet' },
	listSkills: { exclude: 'Not reviewed yet' },
	updateSkill: { exclude: 'Not reviewed yet' },

	getSourceControlStatus: { exclude: 'Not reviewed yet' },
	pullSourceControl: { exclude: 'Not reviewed yet' },
	pushSourceControl: { exclude: 'Not reviewed yet' },

	getTags: { default: true },

	changeRole: { fields: { newRoleName: globalRoleField } },
	createUser: {
		summary: 'Create a user',
		flatten: REQUEST_BODY,
		fields: {
			email: {
				placeholder: 'name@email.com',
				hint: 'If a user with this email already exists, the node returns no item for it',
			},
			role: globalRoleField,
		},
	},
	deleteUser: {
		fields: {
			userId: {
				hint: 'Without a transfer ID in the options, n8n also deletes the workflows and credentials of the user',
			},
		},
	},
	getUsers: { default: true },

	getVariables: { default: true, fields: { state: { default: 'empty' } } },

	activateWorkflow: { exclude: 'Deprecated. publishWorkflow replaces it.' },
	createWorkflow: { omitFields: ['customFields'] },
	deactivateWorkflow: { exclude: 'Deprecated. unpublishWorkflow replaces it.' },
	getDeprecatedWorkflowVersion: { exclude: 'Deprecated. getWorkflowVersion replaces it.' },
	getWorkflows: { default: true, omitFields: ['customFields'] },
	updateWorkflow: { omitFields: ['customFields'] },
	updateWorkflowTags: {
		fields: {
			body: {
				displayName: 'Tags',
				hint: 'Replaces all tags of the workflow, for example [{"id": "2tUt1wbLX592XDdX"}]',
			},
		},
	},
} satisfies Overrides;
