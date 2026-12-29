import { LDAP_DEFAULT_CONFIGURATION } from '@n8n/constants';
import type { INodeProperties } from 'n8n-workflow';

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

const globalRoleField: Partial<INodeProperties> = {
	displayName: 'Role Name or ID',
	type: 'options',
	typeOptions: { loadOptionsMethod: 'getGlobalRoles' },
	default: 'global:member',
	description:
		'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
};

interface Overrides {
	'*'?: { fields: Fields };
	[operationId: string]:
		| {
				exclude?: string;
				summary?: string;
				flatten?: string;
				pagination?: 'offset';
				eslintDisable?: string[];
				fields?: Fields;
				default?: true;
		  }
		| undefined;
}

export const defaultResource = 'workflow';

export const overrides = {
	'*': {
		fields: {
			workflowId: workflowIdLocator,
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

	createLogStreamingDestination: { exclude: 'Not reviewed yet' },
	deleteLogStreamingDestination: { exclude: 'Not reviewed yet' },
	getLogStreamingDestination: { exclude: 'Not reviewed yet' },
	getLogStreamingDestinations: { exclude: 'Not reviewed yet' },
	getLogStreamingEventTypes: { exclude: 'Not reviewed yet' },
	testLogStreamingDestination: { exclude: 'Not reviewed yet' },
	updateLogStreamingDestination: { exclude: 'Not reviewed yet' },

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

	getSecurityPolicy: { default: true },
	updateSecurityPolicy: {
		flatten: 'redactionEnforcement',
		fields: {
			personalSpacePublishing: { default: true },
			personalSpaceSharing: { default: true },
			floor: { displayName: 'Redaction Enforcement Floor' },
		},
	},

	getLdapConfiguration: { default: true },
	runLdapSync: { fields: { type: { default: 'dry' } } },
	updateLdapConfiguration: {
		fields: {
			loginEnabled: {
				default: true,
				hint: 'If you turn this off, n8n deletes the LDAP identities of all users',
			},
			loginLabel: { placeholder: 'LDAP Username or email address' },
			connectionUrl: { placeholder: 'ldap.example.com' },
			connectionSecurity: { default: LDAP_DEFAULT_CONFIGURATION.connectionSecurity },
			connectionPort: { default: LDAP_DEFAULT_CONFIGURATION.connectionPort },
			baseDn: { placeholder: 'dc=example,dc=com' },
			bindingAdminDn: { placeholder: 'cn=admin,dc=example,dc=com', required: false },
			bindingAdminPassword: { typeOptions: { password: true }, required: false },
			firstNameAttribute: { placeholder: 'givenName' },
			lastNameAttribute: { placeholder: 'sn' },
			emailAttribute: { placeholder: 'mail' },
			loginIdAttribute: { placeholder: 'mail' },
			ldapIdAttribute: { placeholder: 'uid' },
			userFilter: { placeholder: '(objectClass=inetOrgPerson)', required: false },
			synchronizationInterval: { default: LDAP_DEFAULT_CONFIGURATION.synchronizationInterval },
			searchTimeout: { default: LDAP_DEFAULT_CONFIGURATION.searchTimeout },
			enforceEmailUniqueness: { default: LDAP_DEFAULT_CONFIGURATION.enforceEmailUniqueness },
			linkExistingAccountsByEmail: {
				default: LDAP_DEFAULT_CONFIGURATION.linkExistingAccountsByEmail,
			},
		},
	},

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

	getOidcConfiguration: { default: true },
	setOidcConfiguration: {
		fields: {
			clientSecret: { typeOptions: { password: true } },
			discoveryEndpoint: {
				placeholder: 'https://accounts.google.com/.well-known/openid-configuration',
			},
			prompt: { default: 'select_account' },
			authenticationContextClassReference: { hint: 'For example ["mfa", "pwd"]' },
			additionalScopes: { required: false },
		},
	},

	getSamlConfiguration: { default: true },
	updateSamlConfiguration: {
		fields: {
			mapping: {
				default: JSON.stringify(
					{
						email: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
						firstName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/firstname',
						lastName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/lastname',
						userPrincipalName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn',
						emailVerified: '',
						n8nInstanceRole: '',
						n8nProjectRoles: [],
					},
					null,
					2,
				),
			},
			metadata: { typeOptions: { rows: 4 }, required: false },
			metadataUrl: { placeholder: 'https://idp.example.com/metadata', required: false },
			loginBinding: { default: 'redirect' },
			loginLabel: { required: false },
			wantAssertionsSigned: { default: true },
			wantMessageSigned: { default: true },
			signingPrivateKey: { typeOptions: { password: true, rows: 4 }, required: false },
			signingCertificate: { typeOptions: { rows: 4 }, required: false },
			acsBinding: { default: 'post' },
			signatureConfig: {
				default: JSON.stringify(
					{
						prefix: 'ds',
						location: { reference: '/samlp:Response/saml:Issuer', action: 'after' },
					},
					null,
					2,
				),
			},
			relayState: { required: false },
		},
	},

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
	deactivateWorkflow: { exclude: 'Deprecated. unpublishWorkflow replaces it.' },
	getDeprecatedWorkflowVersion: { exclude: 'Deprecated. getWorkflowVersion replaces it.' },
	getWorkflows: { default: true },
	updateWorkflowTags: {
		fields: {
			body: {
				displayName: 'Tags',
				hint: 'Replaces all tags of the workflow, for example [{"id": "2tUt1wbLX592XDdX"}]',
			},
		},
	},
} satisfies Overrides;
