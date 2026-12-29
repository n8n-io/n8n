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
					"settingsSsoSaml"
				]
			}
		},
		options: [
			{
				name: "Retrieve the SAML SSO Configuration",
				value: "getSamlConfiguration",
				action: "Retrieve the SAML SSO configuration",
				routing: {
					request: {
						method: "GET",
						url: "/settings/sso/saml"
					}
				}
			},
			{
				name: "Set the SAML SSO Configuration",
				value: "updateSamlConfiguration",
				action: "Set the SAML SSO configuration",
				routing: {
					request: {
						method: "PUT",
						url: "/settings/sso/saml"
					}
				}
			}
		],
		default: "getSamlConfiguration"
	},
	{
		displayName: "Mapping",
		name: "mapping",
		type: "json",
		default: "{\n  \"email\": \"http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress\",\n  \"firstName\": \"http://schemas.xmlsoap.org/ws/2005/05/identity/claims/firstname\",\n  \"lastName\": \"http://schemas.xmlsoap.org/ws/2005/05/identity/claims/lastname\",\n  \"userPrincipalName\": \"http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn\",\n  \"emailVerified\": \"\",\n  \"n8nInstanceRole\": \"\",\n  \"n8nProjectRoles\": []\n}",
		description: "Mapping of SAML attributes to n8n user fields. Use empty strings / empty arrays for unused attributes.",
		routing: {
			send: {
				type: "body",
				property: "mapping",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsSsoSaml"
				],
				operation: [
					"updateSamlConfiguration"
				]
			}
		}
	},
	{
		displayName: "Metadata",
		name: "metadata",
		type: "string",
		default: "",
		description: "Identity provider metadata in XML format. Use an empty string to clear stored metadata (also clears metadataUrl when no URL is provided). Use the redaction placeholder from a prior GET to leave an existing value unchanged.",
		typeOptions: {
			rows: 4
		},
		routing: {
			send: {
				type: "body",
				property: "metadata"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"settingsSsoSaml"
				],
				operation: [
					"updateSamlConfiguration"
				]
			}
		}
	},
	{
		displayName: "Metadata URL",
		name: "metadataUrl",
		type: "string",
		default: "",
		description: "URL to fetch identity provider metadata from. Use an empty string to clear a stored URL.",
		placeholder: "https://idp.example.com/metadata",
		routing: {
			send: {
				type: "body",
				property: "metadataUrl"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"settingsSsoSaml"
				],
				operation: [
					"updateSamlConfiguration"
				]
			}
		}
	},
	{
		displayName: "Ignore SSL",
		name: "ignoreSSL",
		type: "boolean",
		default: false,
		description: "Whether to ignore SSL certificate errors when fetching metadata from a URL",
		routing: {
			send: {
				type: "body",
				property: "ignoreSSL"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsSsoSaml"
				],
				operation: [
					"updateSamlConfiguration"
				]
			}
		}
	},
	{
		displayName: "Login Binding",
		name: "loginBinding",
		type: "options",
		default: "redirect",
		options: [
			{
				name: "Post",
				value: "post"
			},
			{
				name: "Redirect",
				value: "redirect"
			}
		],
		description: "SAML login request binding",
		routing: {
			send: {
				type: "body",
				property: "loginBinding"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsSsoSaml"
				],
				operation: [
					"updateSamlConfiguration"
				]
			}
		}
	},
	{
		displayName: "Login Enabled",
		name: "loginEnabled",
		type: "boolean",
		default: false,
		description: "Whether SAML login is enabled",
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
					"settingsSsoSaml"
				],
				operation: [
					"updateSamlConfiguration"
				]
			}
		}
	},
	{
		displayName: "Login Label",
		name: "loginLabel",
		type: "string",
		default: "",
		description: "Label shown on the SAML login button",
		routing: {
			send: {
				type: "body",
				property: "loginLabel"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"settingsSsoSaml"
				],
				operation: [
					"updateSamlConfiguration"
				]
			}
		}
	},
	{
		displayName: "Authn Requests Signed",
		name: "authnRequestsSigned",
		type: "boolean",
		default: false,
		description: "Whether authentication requests are signed",
		routing: {
			send: {
				type: "body",
				property: "authnRequestsSigned"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsSsoSaml"
				],
				operation: [
					"updateSamlConfiguration"
				]
			}
		}
	},
	{
		displayName: "Want Assertions Signed",
		name: "wantAssertionsSigned",
		type: "boolean",
		default: true,
		description: "Whether signed assertions are required",
		routing: {
			send: {
				type: "body",
				property: "wantAssertionsSigned"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsSsoSaml"
				],
				operation: [
					"updateSamlConfiguration"
				]
			}
		}
	},
	{
		displayName: "Want Message Signed",
		name: "wantMessageSigned",
		type: "boolean",
		default: true,
		description: "Whether signed SAML messages are required",
		routing: {
			send: {
				type: "body",
				property: "wantMessageSigned"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsSsoSaml"
				],
				operation: [
					"updateSamlConfiguration"
				]
			}
		}
	},
	{
		displayName: "Email Verified Required",
		name: "emailVerifiedRequired",
		type: "boolean",
		default: false,
		description: "Whether the identity provider must assert that the user's email address is verified before a login is linked to an existing user by email. When disabled, only an explicit negative assertion is rejected.",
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
					"settingsSsoSaml"
				],
				operation: [
					"updateSamlConfiguration"
				]
			}
		}
	},
	{
		displayName: "Signing Private Key",
		name: "signingPrivateKey",
		type: "string",
		default: "",
		description: "PEM-encoded private key for signing SAML AuthnRequests. Use an empty string to clear an existing key, or the redaction placeholder from a prior GET to leave it unchanged.",
		typeOptions: {
			password: true,
			rows: 4
		},
		routing: {
			send: {
				type: "body",
				property: "signingPrivateKey"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"settingsSsoSaml"
				],
				operation: [
					"updateSamlConfiguration"
				]
			}
		}
	},
	{
		displayName: "Signing Certificate",
		name: "signingCertificate",
		type: "string",
		default: "",
		description: "PEM-encoded certificate containing the public key matching the signing private key. Use an empty string when unused or to clear an existing certificate.",
		typeOptions: {
			rows: 4
		},
		routing: {
			send: {
				type: "body",
				property: "signingCertificate"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"settingsSsoSaml"
				],
				operation: [
					"updateSamlConfiguration"
				]
			}
		}
	},
	{
		displayName: "ACS Binding",
		name: "acsBinding",
		type: "options",
		default: "post",
		options: [
			{
				name: "Post",
				value: "post"
			},
			{
				name: "Redirect",
				value: "redirect"
			}
		],
		description: "Assertion Consumer Service binding",
		routing: {
			send: {
				type: "body",
				property: "acsBinding"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsSsoSaml"
				],
				operation: [
					"updateSamlConfiguration"
				]
			}
		}
	},
	{
		displayName: "Signature Config",
		name: "signatureConfig",
		type: "json",
		default: "{\n  \"prefix\": \"ds\",\n  \"location\": {\n    \"reference\": \"/samlp:Response/saml:Issuer\",\n    \"action\": \"after\"\n  }\n}",
		description: "Configuration for the signature in SAML requests and responses",
		routing: {
			send: {
				type: "body",
				property: "signatureConfig",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsSsoSaml"
				],
				operation: [
					"updateSamlConfiguration"
				]
			}
		}
	},
	{
		displayName: "Relay State",
		name: "relayState",
		type: "string",
		default: "",
		description: "Default relay state value for SAML requests. Use an empty string when unused.",
		routing: {
			send: {
				type: "body",
				property: "relayState"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"settingsSsoSaml"
				],
				operation: [
					"updateSamlConfiguration"
				]
			}
		}
	}
];
