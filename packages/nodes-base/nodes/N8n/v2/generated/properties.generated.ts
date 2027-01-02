import type { INodeProperties } from 'n8n-workflow';

import { properties as agentProperties } from './agent.generated';
import { properties as aiPreferenceProperties } from './aiPreference.generated';
import { properties as auditProperties } from './audit.generated';
import { properties as communityPackageProperties } from './communityPackage.generated';
import { properties as credentialProperties } from './credential.generated';
import { properties as credentialTypePolicyProperties } from './credentialTypePolicy.generated';
import { properties as customFieldProperties } from './customField.generated';
import { properties as dataTableProperties } from './dataTable.generated';
import { properties as discoverProperties } from './discover.generated';
import { properties as evaluationProperties } from './evaluation.generated';
import { properties as executionProperties } from './execution.generated';
import { properties as executionLimitProperties } from './executionLimit.generated';
import { properties as folderProperties } from './folder.generated';
import { properties as insightProperties } from './insight.generated';
import { properties as logStreamingProperties } from './logStreaming.generated';
import { properties as n8nPackageProperties } from './n8nPackage.generated';
import { properties as nodeTypePolicyProperties } from './nodeTypePolicy.generated';
import { properties as projectProperties } from './project.generated';
import { properties as promotionProperties } from './promotion.generated';
import { properties as roleProperties } from './role.generated';
import { properties as roleMappingRuleProperties } from './roleMappingRule.generated';
import { properties as securityPolicyProperties } from './securityPolicy.generated';
import { properties as settingsLdapProperties } from './settingsLdap.generated';
import { properties as settingsOtelProperties } from './settingsOtel.generated';
import { properties as settingsRateLimitProperties } from './settingsRateLimit.generated';
import { properties as settingsSsoOidcProperties } from './settingsSsoOidc.generated';
import { properties as settingsSsoSamlProperties } from './settingsSsoSaml.generated';
import { properties as skillProperties } from './skill.generated';
import { properties as sourceControlProperties } from './sourceControl.generated';
import { properties as tagProperties } from './tag.generated';
import { properties as userProperties } from './user.generated';
import { properties as variableProperties } from './variable.generated';
import { properties as workflowProperties } from './workflow.generated';

export const properties: INodeProperties[] = [
	{
		displayName: "Resource",
		name: "resource",
		type: "options",
		noDataExpression: true,
		options: [
			{
				name: "Agent",
				value: "agent"
			},
			{
				name: "AI Preference",
				value: "aiPreference"
			},
			{
				name: "Audit",
				value: "audit"
			},
			{
				name: "Community Package",
				value: "communityPackage"
			},
			{
				name: "Credential",
				value: "credential"
			},
			{
				name: "Data Table",
				value: "dataTable"
			},
			{
				name: "Discover",
				value: "discover"
			},
			{
				name: "Evaluation",
				value: "evaluation"
			},
			{
				name: "Execution",
				value: "execution"
			},
			{
				name: "Folder",
				value: "folder"
			},
			{
				name: "Insight",
				value: "insight"
			},
			{
				name: "Log Streaming",
				value: "logStreaming"
			},
			{
				name: "Project",
				value: "project"
			},
			{
				name: "Role",
				value: "role"
			},
			{
				name: "Role Mapping Rule",
				value: "roleMappingRule"
			},
			{
				name: "Security Policy",
				value: "securityPolicy"
			},
			{
				name: "Settings LDAP",
				value: "settingsLdap"
			},
			{
				name: "Settings OTel",
				value: "settingsOtel"
			},
			{
				name: "Settings Rate Limit",
				value: "settingsRateLimit"
			},
			{
				name: "Settings SSO OIDC",
				value: "settingsSsoOidc"
			},
			{
				name: "Settings SSO SAML",
				value: "settingsSsoSaml"
			},
			{
				name: "Skill",
				value: "skill"
			},
			{
				name: "Source Control",
				value: "sourceControl"
			},
			{
				name: "Tag",
				value: "tag"
			},
			{
				name: "User",
				value: "user"
			},
			{
				name: "Variable",
				value: "variable"
			},
			{
				name: "Workflow",
				value: "workflow"
			}
		],
		default: "workflow"
	},
	...agentProperties,
	...aiPreferenceProperties,
	...auditProperties,
	...communityPackageProperties,
	...credentialProperties,
	...credentialTypePolicyProperties,
	...customFieldProperties,
	...dataTableProperties,
	...discoverProperties,
	...evaluationProperties,
	...executionProperties,
	...executionLimitProperties,
	...folderProperties,
	...insightProperties,
	...logStreamingProperties,
	...n8nPackageProperties,
	...nodeTypePolicyProperties,
	...projectProperties,
	...promotionProperties,
	...roleProperties,
	...roleMappingRuleProperties,
	...securityPolicyProperties,
	...settingsLdapProperties,
	...settingsOtelProperties,
	...settingsRateLimitProperties,
	...settingsSsoOidcProperties,
	...settingsSsoSamlProperties,
	...skillProperties,
	...sourceControlProperties,
	...tagProperties,
	...userProperties,
	...variableProperties,
	...workflowProperties
];
