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
					"project"
				]
			}
		},
		options: [
			{
				name: "Add One or More Users to a Project",
				value: "addUsersToProject",
				action: "Add one or more users to a project",
				routing: {
					request: {
						method: "POST",
						url: "=/projects/{{ toPathSegment($parameter[\"projectId\"]) }}/users"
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
				name: "Change a User's Role in a Project",
				value: "changeUserRoleInProject",
				action: "Change a user's role in a project",
				routing: {
					request: {
						method: "PATCH",
						url: "=/projects/{{ toPathSegment($parameter[\"projectId\"]) }}/users/{{ toPathSegment($parameter[\"userId\"]) }}"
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
				name: "Create a Project",
				value: "createProject",
				action: "Create a project",
				routing: {
					request: {
						method: "POST",
						url: "/projects"
					}
				}
			},
			{
				name: "Delete a Project",
				value: "deleteProject",
				action: "Delete a project",
				routing: {
					request: {
						method: "DELETE",
						url: "=/projects/{{ toPathSegment($parameter[\"projectId\"]) }}"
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
				name: "Delete a User From a Project",
				value: "deleteUserFromProject",
				action: "Delete a user from a project",
				routing: {
					request: {
						method: "DELETE",
						url: "=/projects/{{ toPathSegment($parameter[\"projectId\"]) }}/users/{{ toPathSegment($parameter[\"userId\"]) }}"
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
				name: "List Project Members",
				value: "getProjectUsers",
				action: "List project members",
				routing: {
					request: {
						method: "GET",
						url: "=/projects/{{ toPathSegment($parameter[\"projectId\"]) }}/users"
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
				name: "Retrieve Projects",
				value: "getProjects",
				action: "Retrieve projects",
				routing: {
					request: {
						method: "GET",
						url: "/projects"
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
				name: "Update a Project",
				value: "updateProject",
				action: "Update a project",
				routing: {
					request: {
						method: "PUT",
						url: "=/projects/{{ toPathSegment($parameter[\"projectId\"]) }}"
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
			}
		],
		default: "getProjects"
	},
	{
		displayName: "Project ID",
		name: "projectId",
		type: "string",
		default: "",
		description: "The ID of the project",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"project"
				],
				operation: [
					"addUsersToProject"
				]
			}
		}
	},
	{
		displayName: "User ID",
		name: "userId",
		type: "string",
		default: "",
		description: "The unique identifier of the user",
		routing: {
			send: {
				type: "body",
				property: "relations[0].userId"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"project"
				],
				operation: [
					"addUsersToProject"
				]
			}
		}
	},
	{
		displayName: "Role Name or ID",
		name: "role",
		type: "options",
		default: "project:viewer",
		description: "Choose from the list, or specify an ID using an <a href=\"https://docs.n8n.io/code/expressions/\">expression</a>",
		typeOptions: {
			loadOptionsMethod: "getProjectRoles"
		},
		routing: {
			send: {
				type: "body",
				property: "relations[0].role"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"project"
				],
				operation: [
					"addUsersToProject"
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
					"project"
				],
				operation: [
					"addUsersToProject"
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
		displayName: "Project ID",
		name: "projectId",
		type: "string",
		default: "",
		description: "The ID of the project",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"project"
				],
				operation: [
					"changeUserRoleInProject"
				]
			}
		}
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
					"project"
				],
				operation: [
					"changeUserRoleInProject"
				]
			}
		}
	},
	{
		displayName: "Role Name or ID",
		name: "role",
		type: "options",
		default: "project:viewer",
		description: "Choose from the list, or specify an ID using an <a href=\"https://docs.n8n.io/code/expressions/\">expression</a>",
		typeOptions: {
			loadOptionsMethod: "getProjectRoles"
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
					"project"
				],
				operation: [
					"changeUserRoleInProject"
				]
			}
		}
	},
	{
		displayName: "Name",
		name: "name",
		type: "string",
		default: "",
		routing: {
			send: {
				type: "body",
				property: "name"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"project"
				],
				operation: [
					"createProject"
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
					"project"
				],
				operation: [
					"createProject"
				]
			}
		},
		options: [
			{
				displayName: "Custom Telemetry Tags",
				name: "customTelemetryTags",
				type: "json",
				default: "[]",
				description: "Custom attributes for the OpenTelemetry spans of the executions in this project. Each key must be unique and not empty. Example: `[{\"key\": \"team\", \"value\": \"marketing\"}]`.",
				routing: {
					send: {
						type: "body",
						property: "customTelemetryTags",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			},
			{
				displayName: "Description",
				name: "description",
				type: "string",
				default: "",
				routing: {
					send: {
						type: "body",
						property: "description"
					}
				}
			},
			{
				displayName: "Icon",
				name: "icon",
				type: "json",
				default: "{}",
				description: "The icon of the project. For an emoji, use `{\"type\": \"emoji\", \"value\": \"🚀\"}`. For an icon, use `{\"type\": \"icon\", \"value\": \"layers\"}`. An icon can also have a `color`, for example `--node--icon--color--blue`.",
				routing: {
					send: {
						type: "body",
						property: "icon",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			},
			{
				displayName: "ID",
				name: "id",
				type: "string",
				default: "",
				description: "Project ID. The server generates an ID when omitted. An ID that is in use returns HTTP 409.",
				routing: {
					send: {
						type: "body",
						property: "id"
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
		displayName: "Project ID",
		name: "projectId",
		type: "string",
		default: "",
		description: "The ID of the project",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"project"
				],
				operation: [
					"deleteProject"
				]
			}
		}
	},
	{
		displayName: "Project ID",
		name: "projectId",
		type: "string",
		default: "",
		description: "The ID of the project",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"project"
				],
				operation: [
					"deleteUserFromProject"
				]
			}
		}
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
					"project"
				],
				operation: [
					"deleteUserFromProject"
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
					"project"
				],
				operation: [
					"getProjects"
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
					"project"
				],
				operation: [
					"getProjects"
				],
				returnAll: [
					false
				]
			}
		}
	},
	{
		displayName: "Project ID",
		name: "projectId",
		type: "string",
		default: "",
		description: "The ID of the project",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"project"
				],
				operation: [
					"getProjectUsers"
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
					"project"
				],
				operation: [
					"getProjectUsers"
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
					"project"
				],
				operation: [
					"getProjectUsers"
				],
				returnAll: [
					false
				]
			}
		}
	},
	{
		displayName: "Project ID",
		name: "projectId",
		type: "string",
		default: "",
		description: "The ID of the project",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"project"
				],
				operation: [
					"updateProject"
				]
			}
		}
	},
	{
		displayName: "Name",
		name: "name",
		type: "string",
		default: "",
		routing: {
			send: {
				type: "body",
				property: "name"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"project"
				],
				operation: [
					"updateProject"
				]
			}
		}
	}
];
