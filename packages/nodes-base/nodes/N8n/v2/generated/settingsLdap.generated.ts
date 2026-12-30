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
					"settingsLdap"
				]
			}
		},
		options: [
			{
				name: "Retrieve LDAP Synchronization History",
				value: "getLdapSync",
				action: "Retrieve LDAP synchronization history",
				routing: {
					request: {
						method: "GET",
						url: "/settings/ldap/sync"
					},
					output: {
						postReceive: [
							{
								type: "rootProperty",
								properties: {
									property: "data"
								}
							}
						]
					}
				}
			},
			{
				name: "Retrieve the LDAP Configuration",
				value: "getLdapConfiguration",
				action: "Retrieve the LDAP configuration",
				routing: {
					request: {
						method: "GET",
						url: "/settings/ldap"
					}
				}
			},
			{
				name: "Set the LDAP Configuration",
				value: "updateLdapConfiguration",
				action: "Set the LDAP configuration",
				routing: {
					request: {
						method: "PUT",
						url: "/settings/ldap"
					}
				}
			},
			{
				name: "Trigger an LDAP Synchronization",
				value: "runLdapSync",
				action: "Trigger an LDAP synchronization",
				routing: {
					request: {
						method: "POST",
						url: "/settings/ldap/sync"
					}
				}
			}
		],
		default: "getLdapConfiguration"
	},
	{
		displayName: "Return All",
		name: "returnAll",
		type: "boolean",
		default: false,
		description: "Whether to return all results or only up to a given limit",
		routing: {
			send: {
				paginate: "={{ $value }}"
			},
			operations: {
				pagination: {
					type: "generic",
					properties: {
						continue: "={{ !!$response.body?.nextCursor }}",
						request: {
							qs: {
								limit: "={{ $request.qs?.[\"limit\"] }}",
								cursor: "={{ $response.body?.nextCursor }}"
							}
						}
					}
				}
			}
		},
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"getLdapSync"
				]
			}
		}
	},
	{
		displayName: "Limit",
		name: "limit",
		type: "number",
		default: 100,
		typeOptions: {
			minValue: 1,
			maxValue: 250
		},
		description: "Max number of results to return",
		routing: {
			send: {
				type: "query",
				property: "limit"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"getLdapSync"
				],
				returnAll: [
					false
				]
			}
		}
	},
	{
		displayName: "Type",
		name: "type",
		type: "options",
		default: "dry",
		options: [
			{
				name: "Dry",
				value: "dry"
			},
			{
				name: "Live",
				value: "live"
			}
		],
		description: "Type of synchronization. 'live' applies changes to the database. 'dry' performs a test run and does not persist changes.",
		routing: {
			send: {
				type: "body",
				property: "type"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"runLdapSync"
				]
			}
		}
	},
	{
		displayName: "Options",
		name: "options",
		type: "collection",
		placeholder: "Add Option",
		default: {},
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"runLdapSync"
				]
			}
		},
		options: [
			{
				displayName: "Idempotency Key",
				name: "idempotencyKey",
				type: "string",
				default: "",
				description: "Safe retry key for this POST. Use 1 to 128 visible ASCII characters. The same key and the same request return the first successful response. A different request with this key returns 422. A retry while the first request is in progress returns 409.",
				hint: "Use the same key only to retry the same request, for example {{ $execution.id }}-{{ $runIndex }}-{{ $itemIndex }}",
				routing: {
					request: {
						headers: {
							"Idempotency-Key": "={{ $value || undefined }}"
						}
					}
				}
			}
		]
	},
	{
		displayName: "Login Enabled",
		name: "loginEnabled",
		type: "boolean",
		default: true,
		description: "Whether LDAP login is enabled. Setting this to false is destructive — it deletes all stored LDAP user identities and disables synchronization.",
		hint: "If you turn this off, n8n deletes the LDAP identities of all users",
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
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "Login Label",
		name: "loginLabel",
		type: "string",
		default: "",
		description: "Label shown on the LDAP login button",
		placeholder: "LDAP Username or email address",
		routing: {
			send: {
				type: "body",
				property: "loginLabel"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "Connection URL",
		name: "connectionUrl",
		type: "string",
		default: "",
		description: "Host name or IP address of the LDAP server, without a protocol or a port",
		placeholder: "ldap.example.com",
		routing: {
			send: {
				type: "body",
				property: "connectionUrl"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "Allow Unauthorized Certs",
		name: "allowUnauthorizedCerts",
		type: "boolean",
		default: false,
		description: "Whether to connect even if SSL certificate validation is not possible",
		routing: {
			send: {
				type: "body",
				property: "allowUnauthorizedCerts"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "Connection Security",
		name: "connectionSecurity",
		type: "options",
		default: "none",
		options: [
			{
				name: "None",
				value: "none"
			},
			{
				name: "Start TLS",
				value: "startTls"
			},
			{
				name: "TLS",
				value: "tls"
			}
		],
		description: "TLS/SSL security mode for the LDAP connection",
		routing: {
			send: {
				type: "body",
				property: "connectionSecurity"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "Connection Port",
		name: "connectionPort",
		type: "number",
		default: 389,
		description: "LDAP server port",
		routing: {
			send: {
				type: "body",
				property: "connectionPort"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "Base DN",
		name: "baseDn",
		type: "string",
		default: "",
		description: "Base DN for LDAP search queries",
		placeholder: "dc=example,dc=com",
		routing: {
			send: {
				type: "body",
				property: "baseDn"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "Binding Admin DN",
		name: "bindingAdminDn",
		type: "string",
		default: "",
		description: "DN of the LDAP admin user for binding",
		placeholder: "cn=admin,dc=example,dc=com",
		routing: {
			send: {
				type: "body",
				property: "bindingAdminDn"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "Binding Admin Password",
		name: "bindingAdminPassword",
		type: "string",
		default: "",
		description: "Password for the LDAP admin user. To keep an existing password unchanged, submit the blanking placeholder from a prior GET response. Use an empty string to clear the password.",
		typeOptions: {
			password: true
		},
		routing: {
			send: {
				type: "body",
				property: "bindingAdminPassword"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "First Name Attribute",
		name: "firstNameAttribute",
		type: "string",
		default: "",
		description: "LDAP attribute mapped to the user's first name",
		placeholder: "givenName",
		routing: {
			send: {
				type: "body",
				property: "firstNameAttribute"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "Last Name Attribute",
		name: "lastNameAttribute",
		type: "string",
		default: "",
		description: "LDAP attribute mapped to the user's last name",
		placeholder: "sn",
		routing: {
			send: {
				type: "body",
				property: "lastNameAttribute"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "Email Attribute",
		name: "emailAttribute",
		type: "string",
		default: "",
		description: "LDAP attribute mapped to the user's email",
		placeholder: "mail",
		routing: {
			send: {
				type: "body",
				property: "emailAttribute"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "Login ID Attribute",
		name: "loginIdAttribute",
		type: "string",
		default: "",
		description: "LDAP attribute used for login (usually the same as emailAttribute)",
		placeholder: "mail",
		routing: {
			send: {
				type: "body",
				property: "loginIdAttribute"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "LDAP ID Attribute",
		name: "ldapIdAttribute",
		type: "string",
		default: "",
		description: "LDAP attribute that uniquely identifies a user",
		placeholder: "uid",
		routing: {
			send: {
				type: "body",
				property: "ldapIdAttribute"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "User Filter",
		name: "userFilter",
		type: "string",
		default: "",
		description: "Additional LDAP filter to apply when searching for users. Use an empty string for no additional filter.",
		placeholder: "(objectClass=inetOrgPerson)",
		routing: {
			send: {
				type: "body",
				property: "userFilter"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "Synchronization Enabled",
		name: "synchronizationEnabled",
		type: "boolean",
		default: false,
		description: "Whether automatic LDAP synchronization is enabled",
		routing: {
			send: {
				type: "body",
				property: "synchronizationEnabled"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "Synchronization Interval",
		name: "synchronizationInterval",
		type: "number",
		default: 60,
		description: "Interval in minutes between automatic synchronizations. Ignored if synchronizationEnabled is false.",
		routing: {
			send: {
				type: "body",
				property: "synchronizationInterval"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "Search Page Size",
		name: "searchPageSize",
		type: "number",
		default: 0,
		description: "Number of LDAP entries to fetch per search page",
		routing: {
			send: {
				type: "body",
				property: "searchPageSize"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "Search Timeout",
		name: "searchTimeout",
		type: "number",
		default: 60,
		description: "LDAP search timeout in seconds",
		routing: {
			send: {
				type: "body",
				property: "searchTimeout"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "Enforce Email Uniqueness",
		name: "enforceEmailUniqueness",
		type: "boolean",
		default: true,
		description: "Whether to enforce that email addresses are unique across LDAP users. When true, if two users have the same email, only the first will be imported.",
		routing: {
			send: {
				type: "body",
				property: "enforceEmailUniqueness"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		}
	},
	{
		displayName: "Options",
		name: "options",
		type: "collection",
		placeholder: "Add Option",
		default: {},
		displayOptions: {
			show: {
				resource: [
					"settingsLdap"
				],
				operation: [
					"updateLdapConfiguration"
				]
			}
		},
		options: [
			{
				displayName: "Link Existing Accounts By Email",
				name: "linkExistingAccountsByEmail",
				type: "boolean",
				default: true,
				description: "Whether an LDAP user may be linked to an existing n8n account that has the same email. When false, login and synchronization skip such users. Optional on PUT; the stored value is kept when omitted.",
				routing: {
					send: {
						type: "body",
						property: "linkExistingAccountsByEmail"
					}
				}
			}
		]
	}
];
