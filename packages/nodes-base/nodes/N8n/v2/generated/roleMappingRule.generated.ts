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
					"roleMappingRule"
				]
			}
		},
		options: [
			{
				name: "Create a Role-Mapping Rule",
				value: "createRoleMappingRule",
				action: "Create a role-mapping rule",
				routing: {
					request: {
						method: "POST",
						url: "/role-mapping-rules"
					}
				}
			},
			{
				name: "Delete a Role-Mapping Rule",
				value: "deleteRoleMappingRule",
				action: "Delete a role-mapping rule",
				routing: {
					request: {
						method: "DELETE",
						url: "=/role-mapping-rules/{{ toPathSegment($parameter[\"roleMappingRuleId\"]) }}"
					}
				}
			},
			{
				name: "Move a Role-Mapping Rule",
				value: "moveRoleMappingRule",
				action: "Move a role-mapping rule",
				routing: {
					request: {
						method: "POST",
						url: "=/role-mapping-rules/{{ toPathSegment($parameter[\"roleMappingRuleId\"]) }}/move"
					}
				}
			},
			{
				name: "Retrieve Role-Mapping Rules",
				value: "getRoleMappingRules",
				action: "Retrieve role-mapping rules",
				routing: {
					request: {
						method: "GET",
						url: "/role-mapping-rules"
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
				name: "Update a Role-Mapping Rule",
				value: "updateRoleMappingRule",
				action: "Update a role-mapping rule",
				routing: {
					request: {
						method: "PATCH",
						url: "=/role-mapping-rules/{{ toPathSegment($parameter[\"roleMappingRuleId\"]) }}"
					}
				}
			}
		],
		default: "getRoleMappingRules"
	},
	{
		displayName: "Type",
		name: "type",
		type: "options",
		default: "",
		options: [
			{
				name: "Instance",
				value: "instance"
			},
			{
				name: "Project",
				value: "project"
			}
		],
		description: "Type of the rule. An `instance` rule assigns a global role. A `project` rule assigns a project role in the projects of the rule.",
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
					"roleMappingRule"
				],
				operation: [
					"createRoleMappingRule"
				]
			}
		}
	},
	{
		displayName: "Expression",
		name: "expression",
		type: "string",
		default: "",
		description: "Condition for a user to get the role. Write it as an n8n expression in double braces. `$claims` contains the claims from the identity provider.",
		typeOptions: {
			editor: "jsEditor",
			rows: 2
		},
		hint: "Keep the double braces, for example {{ $claims.groups.includes('admins') }}",
		routing: {
			send: {
				type: "body",
				property: "expression"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"roleMappingRule"
				],
				operation: [
					"createRoleMappingRule"
				]
			}
		}
	},
	{
		displayName: "Role Name or ID",
		name: "role",
		type: "options",
		default: "",
		description: "Choose from the list, or specify an ID using an <a href=\"https://docs.n8n.io/code/expressions/\">expression</a>",
		typeOptions: {
			loadOptionsMethod: "getRoleMappingRuleRoles",
			loadOptionsDependsOn: [
				"type"
			]
		},
		routing: {
			send: {
				type: "body",
				property: "role"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"roleMappingRule"
				],
				operation: [
					"createRoleMappingRule"
				]
			}
		}
	},
	{
		displayName: "Project Names or IDs",
		name: "projectIds",
		type: "multiOptions",
		default: [],
		description: "Choose from the list, or specify IDs using an <a href=\"https://docs.n8n.io/code/expressions/\">expression</a>",
		typeOptions: {
			loadOptionsMethod: "getTeamProjects"
		},
		routing: {
			send: {
				type: "body",
				property: "projectIds",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				type: [
					"project"
				],
				resource: [
					"roleMappingRule"
				],
				operation: [
					"createRoleMappingRule"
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
					"roleMappingRule"
				],
				operation: [
					"createRoleMappingRule"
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
			},
			{
				displayName: "Order",
				name: "order",
				type: "number",
				default: 0,
				typeOptions: {
					minValue: 0
				},
				description: "Position of the rule among the rules of the same type. The first position is 0. Without a position, the rule goes to the end.",
				routing: {
					send: {
						type: "body",
						property: "order"
					}
				}
			}
		]
	},
	{
		displayName: "Role Mapping Rule ID",
		name: "roleMappingRuleId",
		type: "string",
		default: "",
		description: "The ID of the role mapping rule",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"roleMappingRule"
				],
				operation: [
					"deleteRoleMappingRule"
				]
			}
		}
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
								type: "={{ $request.qs?.[\"type\"] }}",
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
					"roleMappingRule"
				],
				operation: [
					"getRoleMappingRules"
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
					"roleMappingRule"
				],
				operation: [
					"getRoleMappingRules"
				],
				returnAll: [
					false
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
					"roleMappingRule"
				],
				operation: [
					"getRoleMappingRules"
				]
			}
		},
		options: [
			{
				displayName: "Type",
				name: "type",
				type: "options",
				default: "instance",
				options: [
					{
						name: "Instance",
						value: "instance"
					},
					{
						name: "Project",
						value: "project"
					}
				],
				description: "Return only the rules of this type",
				routing: {
					send: {
						type: "query",
						property: "type"
					}
				}
			}
		]
	},
	{
		displayName: "Role Mapping Rule ID",
		name: "roleMappingRuleId",
		type: "string",
		default: "",
		description: "The ID of the role mapping rule",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"roleMappingRule"
				],
				operation: [
					"moveRoleMappingRule"
				]
			}
		}
	},
	{
		displayName: "Target Index",
		name: "targetIndex",
		type: "number",
		default: 0,
		typeOptions: {
			minValue: 0
		},
		description: "New position of the rule among the rules of the same type. The first position is 0. A position after the last rule moves the rule to the end.",
		routing: {
			send: {
				type: "body",
				property: "targetIndex"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"roleMappingRule"
				],
				operation: [
					"moveRoleMappingRule"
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
					"roleMappingRule"
				],
				operation: [
					"moveRoleMappingRule"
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
		displayName: "Role Mapping Rule ID",
		name: "roleMappingRuleId",
		type: "string",
		default: "",
		description: "The ID of the role mapping rule",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"roleMappingRule"
				],
				operation: [
					"updateRoleMappingRule"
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
					"roleMappingRule"
				],
				operation: [
					"updateRoleMappingRule"
				]
			}
		},
		options: [
			{
				displayName: "Expression",
				name: "expression",
				type: "string",
				default: "",
				description: "Condition for a user to get the role. Write it as an n8n expression in double braces. `$claims` contains the claims from the identity provider.",
				typeOptions: {
					editor: "jsEditor",
					rows: 2
				},
				hint: "Keep the double braces, for example {{ $claims.groups.includes('admins') }}",
				routing: {
					send: {
						type: "body",
						property: "expression"
					}
				}
			},
			{
				displayName: "Project Names or IDs",
				name: "projectIds",
				type: "multiOptions",
				default: [],
				description: "Choose from the list, or specify IDs using an <a href=\"https://docs.n8n.io/code/expressions/\">expression</a>",
				typeOptions: {
					loadOptionsMethod: "getTeamProjects"
				},
				hint: "Only for a project rule. Replaces all projects of the rule.",
				routing: {
					send: {
						type: "body",
						property: "projectIds",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			},
			{
				displayName: "Role Name or ID",
				name: "role",
				type: "options",
				default: "",
				description: "Choose from the list, or specify an ID using an <a href=\"https://docs.n8n.io/code/expressions/\">expression</a>",
				typeOptions: {
					loadOptionsMethod: "getRoleMappingRuleRoles"
				},
				routing: {
					send: {
						type: "body",
						property: "role"
					}
				}
			}
		]
	}
];
