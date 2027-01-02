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
					"settingsSsoOidc"
				]
			}
		},
		options: [
			{
				name: "Retrieve the OIDC SSO Configuration",
				value: "getOidcConfiguration",
				action: "Retrieve the OIDC SSO configuration",
				routing: {
					request: {
						method: "GET",
						url: "/settings/sso/oidc"
					}
				}
			},
			{
				name: "Set the OIDC SSO Configuration",
				value: "setOidcConfiguration",
				action: "Set the OIDC SSO configuration",
				routing: {
					request: {
						method: "PUT",
						url: "/settings/sso/oidc"
					}
				}
			}
		],
		default: "getOidcConfiguration"
	},
	{
		displayName: "Client ID",
		name: "clientId",
		type: "string",
		default: "",
		description: "The client ID issued when registering n8n with the OIDC provider",
		routing: {
			send: {
				type: "body",
				property: "clientId"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsSsoOidc"
				],
				operation: [
					"setOidcConfiguration"
				]
			}
		}
	},
	{
		displayName: "Client Secret",
		name: "clientSecret",
		type: "string",
		default: "",
		description: "The client secret issued when registering n8n with the OIDC provider. Submit the redacted sentinel value returned on read to keep the stored secret unchanged.",
		typeOptions: {
			password: true
		},
		routing: {
			send: {
				type: "body",
				property: "clientSecret"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsSsoOidc"
				],
				operation: [
					"setOidcConfiguration"
				]
			}
		}
	},
	{
		displayName: "Discovery Endpoint",
		name: "discoveryEndpoint",
		type: "string",
		default: "",
		description: "The OIDC provider's well-known discovery endpoint",
		placeholder: "https://accounts.google.com/.well-known/openid-configuration",
		routing: {
			send: {
				type: "body",
				property: "discoveryEndpoint"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsSsoOidc"
				],
				operation: [
					"setOidcConfiguration"
				]
			}
		}
	},
	{
		displayName: "Login Enabled",
		name: "loginEnabled",
		type: "boolean",
		default: false,
		description: "Whether OIDC single sign-on is enabled",
		routing: {
			send: {
				type: "body",
				property: "loginEnabled"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsSsoOidc"
				],
				operation: [
					"setOidcConfiguration"
				]
			}
		}
	},
	{
		displayName: "Prompt",
		name: "prompt",
		type: "options",
		default: "select_account",
		options: [
			{
				name: "Consent",
				value: "consent"
			},
			{
				name: "Create",
				value: "create"
			},
			{
				name: "Login",
				value: "login"
			},
			{
				name: "None",
				value: "none"
			},
			{
				name: "Select Account",
				value: "select_account"
			}
		],
		description: "The prompt parameter to use when authenticating",
		routing: {
			send: {
				type: "body",
				property: "prompt"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsSsoOidc"
				],
				operation: [
					"setOidcConfiguration"
				]
			}
		}
	},
	{
		displayName: "Authentication Context Class Reference",
		name: "authenticationContextClassReference",
		type: "json",
		default: "[]",
		description: "ACR values to include in the authorization request (acr_values parameter), in order of preference. Use an empty array when unused.",
		hint: "For example [\"mfa\", \"pwd\"]",
		routing: {
			send: {
				type: "body",
				property: "authenticationContextClassReference",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsSsoOidc"
				],
				operation: [
					"setOidcConfiguration"
				]
			}
		}
	},
	{
		displayName: "Additional Scopes",
		name: "additionalScopes",
		type: "string",
		default: "",
		description: "Additional scopes to request, space separated. n8n always requests `openid`, `profile` and `email`. Use an empty string when unused.",
		routing: {
			send: {
				type: "body",
				property: "additionalScopes"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"settingsSsoOidc"
				],
				operation: [
					"setOidcConfiguration"
				]
			}
		}
	},
	{
		displayName: "Email Verified Required",
		name: "emailVerifiedRequired",
		type: "boolean",
		default: false,
		description: "Whether the identity provider must assert that the user's email address is verified before the login is accepted. When disabled, only an explicit negative assertion is rejected.",
		routing: {
			send: {
				type: "body",
				property: "emailVerifiedRequired"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsSsoOidc"
				],
				operation: [
					"setOidcConfiguration"
				]
			}
		}
	},
	{
		displayName: "RP Initiated Logout Enabled",
		name: "rpInitiatedLogoutEnabled",
		type: "boolean",
		default: false,
		description: "Whether signing out of n8n also ends the session at the OIDC provider via RP-Initiated Logout. When disabled, sign-out is local to n8n only.",
		routing: {
			send: {
				type: "body",
				property: "rpInitiatedLogoutEnabled"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsSsoOidc"
				],
				operation: [
					"setOidcConfiguration"
				]
			}
		}
	}
];
