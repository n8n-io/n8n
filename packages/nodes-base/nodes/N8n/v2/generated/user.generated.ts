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
					"user"
				]
			}
		},
		options: [
			{
				name: "Change a User's Global Role",
				value: "changeRole",
				action: "Change a user's global role",
				routing: {
					request: {
						method: "PATCH",
						url: "=/users/{{ toPathSegment($parameter[\"userId\"]) }}/role"
					},
					output: {
						postReceive: [
							{
								type: "set",
								properties: {
									value: "={{ { \"success\": true } }}"
								}
							}
						]
					}
				}
			},
			{
				name: "Create a User",
				value: "createUser",
				action: "Create a user",
				routing: {
					request: {
						method: "POST",
						url: "/users",
						body: []
					}
				}
			},
			{
				name: "Delete User",
				value: "deleteUser",
				action: "Delete user",
				routing: {
					request: {
						method: "DELETE",
						url: "=/users/{{ toPathSegment($parameter[\"userId\"]) }}"
					},
					output: {
						postReceive: [
							{
								type: "set",
								properties: {
									value: "={{ { \"success\": true } }}"
								}
							}
						]
					}
				}
			},
			{
				name: "Get User by ID/Email",
				value: "getUser",
				action: "Get user by ID/Email",
				routing: {
					request: {
						method: "GET",
						url: "=/users/{{ toPathSegment($parameter[\"userId\"]) }}"
					}
				}
			},
			{
				name: "Retrieve All Users",
				value: "getUsers",
				action: "Retrieve all users",
				routing: {
					request: {
						method: "GET",
						url: "/users"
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
			}
		],
		default: "getUsers"
	},
	{
		displayName: "User ID",
		name: "userId",
		type: "string",
		default: "",
		description: "The ID of the user",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"user"
				],
				operation: [
					"changeRole"
				]
			}
		}
	},
	{
		displayName: "Role Name or ID",
		name: "newRoleName",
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
			loadOptionsMethod: "getGlobalRoles"
		},
		routing: {
			send: {
				type: "body",
				property: "newRoleName"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"user"
				],
				operation: [
					"changeRole"
				]
			}
		}
	},
	{
		displayName: "Email",
		name: "email",
		type: "string",
		default: "",
		placeholder: "name@email.com",
		hint: "If a user with this email already exists, the node returns no item for it",
		routing: {
			send: {
				type: "body",
				property: "[0].email"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"user"
				],
				operation: [
					"createUser"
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
					"user"
				],
				operation: [
					"createUser"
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
				displayName: "Role Name or ID",
				name: "role",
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
					loadOptionsMethod: "getGlobalRoles"
				},
				routing: {
					send: {
						type: "body",
						property: "[0].role"
					}
				}
			}
		]
	},
	{
		displayName: "User ID",
		name: "userId",
		type: "string",
		default: "",
		description: "The ID of the user",
		hint: "Without a transfer ID in the options, n8n also deletes the workflows and credentials of the user",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"user"
				],
				operation: [
					"deleteUser"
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
					"user"
				],
				operation: [
					"deleteUser"
				]
			}
		},
		options: [
			{
				displayName: "Transfer ID",
				name: "transferId",
				type: "string",
				default: "",
				description: "ID of the project to transfer the deleted user's workflows and credentials to. Omit to delete those resources instead of transferring them.",
				routing: {
					send: {
						type: "query",
						property: "transferId"
					}
				}
			}
		]
	},
	{
		displayName: "User ID",
		name: "userId",
		type: "string",
		default: "",
		description: "The ID or email of the user",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"user"
				],
				operation: [
					"getUser"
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
					"user"
				],
				operation: [
					"getUser"
				]
			}
		},
		options: [
			{
				displayName: "Include Role",
				name: "includeRole",
				type: "boolean",
				default: false,
				routing: {
					send: {
						type: "query",
						property: "includeRole",
						value: "={{ String($value) }}"
					}
				}
			}
		]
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
								includeRole: "={{ $request.qs?.[\"includeRole\"] }}",
								projectId: "={{ $request.qs?.[\"projectId\"] }}",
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
					"user"
				],
				operation: [
					"getUsers"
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
					"user"
				],
				operation: [
					"getUsers"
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
					"user"
				],
				operation: [
					"getUsers"
				]
			}
		},
		options: [
			{
				displayName: "Include Role",
				name: "includeRole",
				type: "boolean",
				default: false,
				routing: {
					send: {
						type: "query",
						property: "includeRole",
						value: "={{ String($value) }}"
					}
				}
			},
			{
				displayName: "Project ID",
				name: "projectId",
				type: "string",
				default: "",
				routing: {
					send: {
						type: "query",
						property: "projectId"
					}
				}
			}
		]
	}
];
