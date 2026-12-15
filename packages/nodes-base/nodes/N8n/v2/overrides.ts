import type { INodeProperties } from 'n8n-workflow';

import { workflowIdLocator } from '../shared/WorkflowLocator';

type Fields = Record<string, Partial<INodeProperties>>;

const projectRoleField: Partial<INodeProperties> = {
	displayName: 'Role Name or ID',
	type: 'options',
	typeOptions: { loadOptionsMethod: 'getProjectRoles' },
	default: 'project:viewer',
	description:
		'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
};

const aiPreferenceWriteFields: Fields = {
	scope: { default: 'user' },
	userId: { description: 'The ID of the user that owns the preference' },
	projectId: { description: 'The ID of the project that owns the preference' },
};

const aiPreferenceCreateFields: Fields = {
	...aiPreferenceWriteFields,
	userId: {
		required: false,
		description:
			'The ID of the user that owns the preference. Leave empty to create the preference for yourself.',
	},
};

const aiPreferenceWriteTargets = {
	userId: { scope: ['user'] },
	projectId: { scope: ['project'] },
};

// The API accepts the Project ID filter only with no scope or with the project scope.
const aiPreferenceScopeFilter: Partial<INodeProperties> = { default: 'project' };

interface Overrides {
	'*'?: { fields: Fields };
	[operationId: string]:
		| {
				exclude?: string;
				flatten?: string;
				pagination?: 'offset';
				eslintDisable?: string[];
				fields?: Fields;
				default?: true;
				showWhen?: Record<string, Record<string, string[]>>;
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

	createAiPreference: { fields: aiPreferenceCreateFields, showWhen: aiPreferenceWriteTargets },
	listAiPreferences: { default: true, fields: { scope: aiPreferenceScopeFilter } },
	updateAiPreference: { fields: aiPreferenceWriteFields, showWhen: aiPreferenceWriteTargets },

	generateAudit: {
		default: true,
		flatten: 'additionalOptions',
		fields: { daysAbandonedWorkflow: { default: 90 } },
	},

	getInstalledPackages: { exclude: 'Not reviewed yet' },
	installPackage: { exclude: 'Not reviewed yet' },
	uninstallPackage: { exclude: 'Not reviewed yet' },
	updatePackage: { exclude: 'Not reviewed yet' },

	createCredential: { default: true },
	getCredential: { exclude: 'Not reviewed yet' },
	getCredentialDependencies: { exclude: 'Not reviewed yet' },
	getCredentials: { exclude: 'Not reviewed yet' },
	testCredential: { exclude: 'Not reviewed yet' },
	transferCredential: { exclude: 'Not reviewed yet' },
	updateCredential: { exclude: 'Not reviewed yet' },

	createCredentialTypePolicyDocument: { exclude: 'Not reviewed yet' },
	deleteCredentialTypePolicyDocument: { exclude: 'Not reviewed yet' },
	getCredentialTypeInstancePolicy: { exclude: 'Not reviewed yet' },
	getCredentialTypePolicyAttachments: { exclude: 'Not reviewed yet' },
	getCredentialTypePolicyDocument: { exclude: 'Not reviewed yet' },
	getCredentialTypeProjectPolicy: { exclude: 'Not reviewed yet' },
	listCredentialTypePolicyDocuments: { exclude: 'Not reviewed yet' },
	putCredentialTypeInstancePolicy: { exclude: 'Not reviewed yet' },
	putCredentialTypeProjectPolicy: { exclude: 'Not reviewed yet' },
	replaceCredentialTypePolicyAttachments: { exclude: 'Not reviewed yet' },
	updateCredentialTypePolicyDocument: { exclude: 'Not reviewed yet' },

	clearDataTableRows: { exclude: 'Not reviewed yet' },
	createDataTable: { exclude: 'Not reviewed yet' },
	createDataTableColumn: { exclude: 'Not reviewed yet' },
	createDataTableRows: { exclude: 'Not reviewed yet' },
	deleteDataTable: { exclude: 'Not reviewed yet' },
	deleteDataTableColumn: { exclude: 'Not reviewed yet' },
	deleteDataTableRows: { exclude: 'Not reviewed yet' },
	getDataTable: { exclude: 'Not reviewed yet' },
	getDataTableDependencies: { exclude: 'Not reviewed yet' },
	listDataTableColumns: { exclude: 'Not reviewed yet' },
	listDataTableRows: { exclude: 'Not reviewed yet' },
	listDataTables: { exclude: 'Not reviewed yet' },
	updateDataTable: { exclude: 'Not reviewed yet' },
	updateDataTableColumn: { exclude: 'Not reviewed yet' },
	updateDataTableRows: { exclude: 'Not reviewed yet' },
	upsertDataTableRow: { exclude: 'Not reviewed yet' },

	getDiscover: { exclude: 'Not reviewed yet' },

	getTestRuns: {
		default: true,
		fields: { status: { default: 'completed' } },
	},

	getExecution: { fields: { redactExecutionData: { default: true } } },
	getExecutionTags: { exclude: 'Not reviewed yet' },
	getExecutions: {
		default: true,
		fields: { redactExecutionData: { default: true }, status: { default: 'success' } },
	},
	retryExecution: { exclude: 'Not reviewed yet' },
	stopExecution: { exclude: 'Not reviewed yet' },
	stopManyExecutions: { exclude: 'Not reviewed yet' },
	updateExecutionTags: { exclude: 'Not reviewed yet' },

	assignExecutionLimitPolicyProjects: { exclude: 'Not reviewed yet' },
	createExecutionLimitPolicy: { exclude: 'Not reviewed yet' },
	deleteExecutionLimitPolicy: { exclude: 'Not reviewed yet' },
	deleteProjectExecutionLimit: { exclude: 'Not reviewed yet' },
	duplicateExecutionLimitPolicy: { exclude: 'Not reviewed yet' },
	getExecutionLimitPolicy: { exclude: 'Not reviewed yet' },
	getExecutionLimitScopePolicy: { exclude: 'Not reviewed yet' },
	getInstanceExecutionLimit: { exclude: 'Not reviewed yet' },
	getInstanceExecutionUsage: { exclude: 'Not reviewed yet' },
	getProjectExecutionLimit: { exclude: 'Not reviewed yet' },
	getProjectExecutionUsage: { exclude: 'Not reviewed yet' },
	listExecutionLimitPolicies: { exclude: 'Not reviewed yet' },
	listExecutionLimitPolicyProjects: { exclude: 'Not reviewed yet' },
	listProjectExecutionUsage: { exclude: 'Not reviewed yet' },
	putExecutionLimitScopePolicy: { exclude: 'Not reviewed yet' },
	putInstanceExecutionLimit: { exclude: 'Not reviewed yet' },
	putProjectExecutionLimit: { exclude: 'Not reviewed yet' },
	unassignExecutionLimitPolicyProjects: { exclude: 'Not reviewed yet' },
	updateExecutionLimitPolicy: { exclude: 'Not reviewed yet' },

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

	createLogStreamingDestination: { exclude: 'Not reviewed yet' },
	deleteLogStreamingDestination: { exclude: 'Not reviewed yet' },
	getLogStreamingDestination: { exclude: 'Not reviewed yet' },
	getLogStreamingDestinations: { exclude: 'Not reviewed yet' },
	getLogStreamingEventTypes: { exclude: 'Not reviewed yet' },
	testLogStreamingDestination: { exclude: 'Not reviewed yet' },
	updateLogStreamingDestination: { exclude: 'Not reviewed yet' },

	exportPackage: { exclude: 'Not reviewed yet' },
	importPackage: { exclude: 'Not reviewed yet' },
	importPackageSelection: { exclude: 'Not reviewed yet' },

	createNodeTypePolicyDocument: { exclude: 'Not reviewed yet' },
	deleteNodeTypePolicyDocument: { exclude: 'Not reviewed yet' },
	getNodeTypeInstancePolicy: { exclude: 'Not reviewed yet' },
	getNodeTypePolicyAttachments: { exclude: 'Not reviewed yet' },
	getNodeTypePolicyDocument: { exclude: 'Not reviewed yet' },
	getNodeTypeProjectPolicy: { exclude: 'Not reviewed yet' },
	listNodeTypePolicyDocuments: { exclude: 'Not reviewed yet' },
	putNodeTypeInstancePolicy: { exclude: 'Not reviewed yet' },
	putNodeTypeProjectPolicy: { exclude: 'Not reviewed yet' },
	replaceNodeTypePolicyAttachments: { exclude: 'Not reviewed yet' },
	updateNodeTypePolicyDocument: { exclude: 'Not reviewed yet' },

	addUsersToProject: { flatten: 'relations', fields: { role: projectRoleField } },
	changeUserRoleInProject: { fields: { role: projectRoleField } },
	getProjects: { default: true },

	addProjectToPromotionEnvironment: { exclude: 'Not reviewed yet' },
	applyPackage: { exclude: 'Not reviewed yet' },
	applyProjectSelection: { exclude: 'Not reviewed yet' },
	connectPromotionCheckout: { exclude: 'Not reviewed yet' },
	continueApplyPackage: { exclude: 'Not reviewed yet' },
	continueApplyProjectSelection: { exclude: 'Not reviewed yet' },
	createPromotionEnvironment: { exclude: 'Not reviewed yet' },
	createPromotionProvider: { exclude: 'Not reviewed yet' },
	deletePromotionEnvironment: { exclude: 'Not reviewed yet' },
	deletePromotionProvider: { exclude: 'Not reviewed yet' },
	disconnectPromotionCheckout: { exclude: 'Not reviewed yet' },
	getInstanceApplyChangeDetails: { exclude: 'Not reviewed yet' },
	getInstanceApplyChanges: { exclude: 'Not reviewed yet' },
	getPromoteCheck: { exclude: 'Not reviewed yet' },
	getPromotionChangeDetails: { exclude: 'Not reviewed yet' },
	getPromotionChanges: { exclude: 'Not reviewed yet' },
	getPromotionEnvironment: { exclude: 'Not reviewed yet' },
	getPromotionEnvironmentMissingProjects: { exclude: 'Not reviewed yet' },
	getPromotionEnvironmentProjects: { exclude: 'Not reviewed yet' },
	getPromotionEnvironmentApplyPackageProjects: { exclude: 'Not reviewed yet' },
	getPromotionEnvironments: { exclude: 'Not reviewed yet' },
	getPromotionProvider: { exclude: 'Not reviewed yet' },
	getPromotionProviderRepositories: { exclude: 'Not reviewed yet' },
	getPromotionProviderRepositoryBranches: { exclude: 'Not reviewed yet' },
	getPromotionProviders: { exclude: 'Not reviewed yet' },
	getPromotionReview: { exclude: 'Not reviewed yet' },
	getPromotionReviews: { exclude: 'Not reviewed yet' },
	getPromotionSettings: { exclude: 'Not reviewed yet' },
	promotePackage: { exclude: 'Not reviewed yet' },
	promoteProjectSelection: { exclude: 'Not reviewed yet' },
	removeProjectFromPromotionEnvironment: { exclude: 'Not reviewed yet' },
	updatePromotionEnvironment: { exclude: 'Not reviewed yet' },
	updatePromotionProvider: { exclude: 'Not reviewed yet' },
	updatePromotionSettings: { exclude: 'Not reviewed yet' },

	createRole: { exclude: 'Not reviewed yet' },
	deleteRole: { exclude: 'Not reviewed yet' },
	getAllRoles: { exclude: 'Not reviewed yet' },
	getRole: { exclude: 'Not reviewed yet' },
	updateRole: { exclude: 'Not reviewed yet' },

	createRoleMappingRule: { exclude: 'Not reviewed yet' },
	deleteRoleMappingRule: { exclude: 'Not reviewed yet' },
	getRoleMappingRules: { exclude: 'Not reviewed yet' },
	moveRoleMappingRule: { exclude: 'Not reviewed yet' },
	updateRoleMappingRule: { exclude: 'Not reviewed yet' },

	getSecurityPolicy: { exclude: 'Not reviewed yet' },
	updateSecurityPolicy: { exclude: 'Not reviewed yet' },

	getLdapConfiguration: { exclude: 'Not reviewed yet' },
	getLdapSync: { exclude: 'Not reviewed yet' },
	runLdapSync: { exclude: 'Not reviewed yet' },
	updateLdapConfiguration: { exclude: 'Not reviewed yet' },

	getOtelSettings: { exclude: 'Not reviewed yet' },
	testOtelTrace: { exclude: 'Not reviewed yet' },
	updateOtelSettings: { exclude: 'Not reviewed yet' },

	getRateLimitSettings: { exclude: 'Not reviewed yet' },
	updateRateLimitSettings: { exclude: 'Not reviewed yet' },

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

	changeRole: { exclude: 'Not reviewed yet' },
	createUser: { exclude: 'Not reviewed yet' },
	deleteUser: { exclude: 'Not reviewed yet' },
	getUser: { default: true },
	getUsers: { exclude: 'Not reviewed yet' },

	getVariables: { default: true, fields: { state: { default: 'empty' } } },

	activateWorkflow: { exclude: 'Deprecated. publishWorkflow replaces it.' },
	archiveWorkflow: { exclude: 'Not reviewed yet' },
	deactivateWorkflow: { exclude: 'Deprecated. unpublishWorkflow replaces it.' },
	getDeprecatedWorkflowVersion: { exclude: 'Deprecated. getWorkflowVersion replaces it.' },
	getWorkflowDependencies: { exclude: 'Not reviewed yet' },
	getWorkflowHistory: { exclude: 'Not reviewed yet' },
	getWorkflowPublicationStatus: { exclude: 'Not reviewed yet' },
	getWorkflowTags: { exclude: 'Not reviewed yet' },
	getWorkflows: { default: true },
	transferWorkflow: { exclude: 'Not reviewed yet' },
	unarchiveWorkflow: { exclude: 'Not reviewed yet' },
	updateWorkflowTags: { exclude: 'Not reviewed yet' },
} satisfies Overrides;
