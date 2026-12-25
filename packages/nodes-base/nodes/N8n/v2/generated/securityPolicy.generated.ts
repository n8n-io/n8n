import type { INodeProperties } from 'n8n-workflow';

export const properties: INodeProperties[] = [
	{
		displayName: "Operation",
		name: "operation",
		type: "options",
		noDataExpression: true,
		displayOptions: {
			show: {
				resource: [
					"securityPolicy"
				]
			}
		},
		options: [
			{
				name: "Retrieve the Security Policy",
				value: "getSecurityPolicy",
				action: "Retrieve the security policy",
				routing: {
					request: {
						method: "GET",
						url: "/settings/security-policy"
					}
				}
			},
			{
				name: "Set the Security Policy",
				value: "updateSecurityPolicy",
				action: "Set the security policy",
				routing: {
					request: {
						method: "PUT",
						url: "/settings/security-policy"
					}
				}
			}
		],
		default: "getSecurityPolicy"
	},
	{
		displayName: "Personal Space Publishing",
		name: "personalSpacePublishing",
		type: "boolean",
		default: false,
		description: "Whether members may publish workflows and agents from their personal space",
		routing: {
			send: {
				type: "body",
				property: "personalSpacePublishing"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"securityPolicy"
				],
				operation: [
					"updateSecurityPolicy"
				]
			}
		}
	},
	{
		displayName: "Personal Space Sharing",
		name: "personalSpaceSharing",
		type: "boolean",
		default: false,
		description: "Whether members may share workflows and credentials from their personal space",
		routing: {
			send: {
				type: "body",
				property: "personalSpaceSharing"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"securityPolicy"
				],
				operation: [
					"updateSecurityPolicy"
				]
			}
		}
	},
	{
		displayName: "Redaction Enforcement Floor",
		name: "floor",
		type: "options",
		default: "off",
		options: [
			{
				name: "All",
				value: "all"
			},
			{
				name: "Off",
				value: "off"
			},
			{
				name: "Production",
				value: "production"
			}
		],
		description: "Minimum execution-data redaction level enforced across the instance",
		routing: {
			send: {
				type: "body",
				property: "redactionEnforcement.floor"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"securityPolicy"
				],
				operation: [
					"updateSecurityPolicy"
				]
			}
		}
	}
];
