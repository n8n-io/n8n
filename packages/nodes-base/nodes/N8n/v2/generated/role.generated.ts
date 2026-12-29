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
					"role"
				]
			}
		},
		options: [
			{
				name: "Create a Custom Role",
				value: "createRole",
				action: "Create a custom role",
				routing: {
					request: {
						method: "POST",
						url: "/roles"
					}
				}
			},
			{
				name: "Delete a Custom Role",
				value: "deleteRole",
				action: "Delete a custom role",
				routing: {
					request: {
						method: "DELETE",
						url: "=/roles/{{ toPathSegment($parameter[\"roleSlug\"]) }}"
					}
				}
			},
			{
				name: "Retrieve a Role",
				value: "getRole",
				action: "Retrieve a role",
				routing: {
					request: {
						method: "GET",
						url: "=/roles/{{ toPathSegment($parameter[\"roleSlug\"]) }}"
					}
				}
			},
			{
				name: "Retrieve All Roles",
				value: "getAllRoles",
				action: "Retrieve all roles",
				routing: {
					request: {
						method: "GET",
						url: "/roles"
					},
					output: {
						postReceive: [
							{
								type: "set",
								properties: {
									value: "={{ { \"data\": [].concat($response.body[\"global\"], $response.body[\"project\"]) } }}"
								}
							},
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
				name: "Update a Custom Role",
				value: "updateRole",
				action: "Update a custom role",
				routing: {
					request: {
						method: "PUT",
						url: "=/roles/{{ toPathSegment($parameter[\"roleSlug\"]) }}"
					}
				}
			}
		],
		default: "getAllRoles"
	},
	{
		displayName: "Display Name",
		name: "displayName",
		type: "string",
		default: "",
		description: "Name of the role",
		routing: {
			send: {
				type: "body",
				property: "displayName"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"role"
				],
				operation: [
					"createRole"
				]
			}
		}
	},
	{
		displayName: "Role Type",
		name: "roleType",
		type: "options",
		default: "",
		options: [
			{
				name: "Global",
				value: "global"
			},
			{
				name: "Project",
				value: "project"
			}
		],
		description: "Type of the role. A `global` role applies to the whole instance. A `project` role applies to the projects where a user has it.",
		routing: {
			send: {
				type: "body",
				property: "roleType"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"role"
				],
				operation: [
					"createRole"
				]
			}
		}
	},
	{
		displayName: "Scope Names or IDs",
		name: "scopes",
		type: "multiOptions",
		default: [],
		description: "Choose from the list, or specify IDs using an <a href=\"https://docs.n8n.io/code/expressions/\">expression</a>",
		typeOptions: {
			loadOptionsMethod: "getRoleScopes",
			loadOptionsDependsOn: [
				"roleType"
			]
		},
		routing: {
			send: {
				type: "body",
				property: "scopes",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"role"
				],
				operation: [
					"createRole"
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
					"role"
				],
				operation: [
					"createRole"
				]
			}
		},
		options: [
			{
				displayName: "Description",
				name: "description",
				type: "string",
				default: "",
				description: "Description of the role",
				routing: {
					send: {
						type: "body",
						property: "description"
					}
				}
			},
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
		displayName: "Role Name or ID",
		name: "roleSlug",
		type: "options",
		default: "",
		description: "Choose from the list, or specify an ID using an <a href=\"https://docs.n8n.io/code/expressions/\">expression</a>",
		typeOptions: {
			loadOptionsMethod: "getCustomRoles"
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"role"
				],
				operation: [
					"deleteRole"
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
					"role"
				],
				operation: [
					"deleteRole"
				]
			}
		},
		options: [
			{
				displayName: "Reassign Users to Role Name or ID",
				name: "reassignRoleSlug",
				type: "options",
				default: "global:member",
				options: [
					{
						name: "Global Admin",
						value: "global:admin"
					},
					{
						name: "Global Chat User",
						value: "global:chatUser"
					},
					{
						name: "Global Member",
						value: "global:member"
					}
				],
				description: "Choose from the list, or specify an ID using an <a href=\"https://docs.n8n.io/code/expressions/\">expression</a>",
				typeOptions: {
					loadOptionsMethod: "getReassignmentRoles",
					loadOptionsDependsOn: [
						"roleSlug"
					]
				},
				hint: "Only for a global role. The API key also needs the user:changeRole scope.",
				routing: {
					send: {
						type: "query",
						property: "reassignRoleSlug"
					}
				}
			}
		]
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
					"role"
				],
				operation: [
					"getAllRoles"
				]
			}
		},
		options: [
			{
				displayName: "With Usage Count",
				name: "withUsageCount",
				type: "boolean",
				default: true,
				description: "Whether to include how many users and projects use each role",
				routing: {
					send: {
						type: "query",
						property: "withUsageCount",
						value: "={{ String($value) }}"
					}
				}
			}
		]
	},
	{
		displayName: "Role Name or ID",
		name: "roleSlug",
		type: "options",
		default: "",
		description: "Choose from the list, or specify an ID using an <a href=\"https://docs.n8n.io/code/expressions/\">expression</a>",
		typeOptions: {
			loadOptionsMethod: "getAllRoles"
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"role"
				],
				operation: [
					"getRole"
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
					"role"
				],
				operation: [
					"getRole"
				]
			}
		},
		options: [
			{
				displayName: "With Usage Count",
				name: "withUsageCount",
				type: "boolean",
				default: true,
				description: "Whether to include how many users and projects use each role",
				routing: {
					send: {
						type: "query",
						property: "withUsageCount",
						value: "={{ String($value) }}"
					}
				}
			}
		]
	},
	{
		displayName: "Role Name or ID",
		name: "roleSlug",
		type: "options",
		default: "",
		description: "Choose from the list, or specify an ID using an <a href=\"https://docs.n8n.io/code/expressions/\">expression</a>",
		typeOptions: {
			loadOptionsMethod: "getCustomRoles"
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"role"
				],
				operation: [
					"updateRole"
				]
			}
		}
	},
	{
		displayName: "Display Name",
		name: "displayName",
		type: "string",
		default: "",
		description: "Name of the role",
		routing: {
			send: {
				type: "body",
				property: "displayName"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"role"
				],
				operation: [
					"updateRole"
				]
			}
		}
	},
	{
		displayName: "Description",
		name: "description",
		type: "string",
		default: "",
		description: "Description of the role",
		hint: "Leave empty to remove the current description",
		routing: {
			send: {
				type: "body",
				property: "description"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"role"
				],
				operation: [
					"updateRole"
				]
			}
		}
	},
	{
		displayName: "Scope Names or IDs",
		name: "scopes",
		type: "multiOptions",
		default: [],
		description: "Choose from the list, or specify IDs using an <a href=\"https://docs.n8n.io/code/expressions/\">expression</a>",
		typeOptions: {
			loadOptionsMethod: "getRoleScopes",
			loadOptionsDependsOn: [
				"roleSlug"
			]
		},
		hint: "Replaces all scopes of the role",
		routing: {
			send: {
				type: "body",
				property: "scopes",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"role"
				],
				operation: [
					"updateRole"
				]
			}
		}
	}
];
