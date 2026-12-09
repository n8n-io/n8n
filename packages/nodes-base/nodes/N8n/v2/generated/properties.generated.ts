import type { INodeProperties } from 'n8n-workflow';

export const properties: INodeProperties[] = [
	{
		displayName: "Resource",
		name: "resource",
		type: "options",
		noDataExpression: true,
		options: [
			{
				name: "Audit",
				value: "audit"
			},
			{
				name: "Credential",
				value: "credential"
			},
			{
				name: "Execution",
				value: "execution"
			},
			{
				name: "Project",
				value: "project"
			},
			{
				name: "User",
				value: "user"
			},
			{
				name: "Workflow",
				value: "workflow"
			}
		],
		default: "workflow"
	},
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
			}
		],
		default: "addUsersToProject"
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
		displayName: "Operation",
		name: "operation",
		type: "options",
		noDataExpression: true,
		displayOptions: {
			show: {
				resource: [
					"credential"
				]
			}
		},
		options: [
			{
				name: "Create a Credential",
				value: "createCredential",
				action: "Create a credential",
				routing: {
					request: {
						method: "POST",
						url: "/credentials"
					}
				}
			},
			{
				name: "Delete Credential by ID",
				value: "deleteCredential",
				action: "Delete credential by ID",
				routing: {
					request: {
						method: "DELETE",
						url: "=/credentials/{{ toPathSegment($parameter[\"credentialId\"]) }}"
					}
				}
			},
			{
				name: "Show Credential Data Schema",
				value: "getCredentialSchema",
				action: "Show credential data schema",
				routing: {
					request: {
						method: "GET",
						url: "=/credentials/schema/{{ toPathSegment($parameter[\"credentialTypeName\"]) }}"
					}
				}
			}
		],
		default: "createCredential"
	},
	{
		displayName: "Name",
		name: "name",
		type: "string",
		default: "",
		description: "The name of the credential",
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
					"credential"
				],
				operation: [
					"createCredential"
				]
			}
		}
	},
	{
		displayName: "Type",
		name: "type",
		type: "string",
		default: "",
		description: "The credential type",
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
					"credential"
				],
				operation: [
					"createCredential"
				]
			}
		}
	},
	{
		displayName: "Data",
		name: "data",
		type: "json",
		default: "{}",
		description: "The credential data. Fields also accept n8n expressions, which are strings that start with \"=\".",
		routing: {
			send: {
				type: "body",
				property: "data",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"credential"
				],
				operation: [
					"createCredential"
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
					"credential"
				],
				operation: [
					"createCredential"
				]
			}
		},
		options: [
			{
				displayName: "Description",
				name: "description",
				type: "string",
				default: "",
				description: "Plain text, up to 512 characters. A blank value is saved as null.",
				routing: {
					send: {
						type: "body",
						property: "description"
					}
				}
			},
			{
				displayName: "ID",
				name: "id",
				type: "string",
				default: "",
				description: "An unused credential ID of 1–16 letters, digits, underscores, or hyphens. The supplied ID is preserved exactly. Omit to generate an ID.",
				routing: {
					send: {
						type: "body",
						property: "id"
					}
				}
			},
			{
				displayName: "Is Resolvable",
				name: "isResolvable",
				type: "boolean",
				default: false,
				description: "Whether this credential has resolvable fields",
				routing: {
					send: {
						type: "body",
						property: "isResolvable"
					}
				}
			},
			{
				displayName: "Project ID",
				name: "projectId",
				type: "string",
				default: "",
				description: "Project to create the credential in. Defaults to the user's personal project.",
				routing: {
					send: {
						type: "body",
						property: "projectId"
					}
				}
			}
		]
	},
	{
		displayName: "Credential ID",
		name: "credentialId",
		type: "string",
		default: "",
		description: "The ID of the credential",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"credential"
				],
				operation: [
					"deleteCredential"
				]
			}
		}
	},
	{
		displayName: "Credential Type Name",
		name: "credentialTypeName",
		type: "string",
		default: "",
		description: "The credential type name that you want to get the schema for",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"credential"
				],
				operation: [
					"getCredentialSchema"
				]
			}
		}
	},
	{
		displayName: "Operation",
		name: "operation",
		type: "options",
		noDataExpression: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				]
			}
		},
		options: [
			{
				name: "Create a Workflow",
				value: "createWorkflow",
				action: "Create a workflow",
				routing: {
					request: {
						method: "POST",
						url: "/workflows"
					}
				}
			},
			{
				name: "Delete a Workflow",
				value: "deleteWorkflow",
				action: "Delete a workflow",
				routing: {
					request: {
						method: "DELETE"
					}
				}
			},
			{
				name: "Publish a Workflow",
				value: "publishWorkflow",
				action: "Publish a workflow",
				routing: {
					request: {
						method: "POST"
					}
				}
			},
			{
				name: "Retrieve a Workflow",
				value: "getWorkflow",
				action: "Retrieve a workflow",
				routing: {
					request: {
						method: "GET"
					}
				}
			},
			{
				name: "Retrieve a Workflow Version",
				value: "getWorkflowVersion",
				action: "Retrieve a workflow version",
				routing: {
					request: {
						method: "GET"
					}
				}
			},
			{
				name: "Retrieve All Workflows",
				value: "getWorkflows",
				action: "Retrieve all workflows",
				routing: {
					request: {
						method: "GET",
						url: "/workflows"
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
				name: "Unpublish a Workflow",
				value: "unpublishWorkflow",
				action: "Unpublish a workflow",
				routing: {
					request: {
						method: "POST"
					}
				}
			},
			{
				name: "Update a Workflow",
				value: "updateWorkflow",
				action: "Update a workflow",
				routing: {
					request: {
						method: "PUT"
					}
				}
			}
		],
		default: "getWorkflows"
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
					"workflow"
				],
				operation: [
					"createWorkflow"
				]
			}
		}
	},
	{
		displayName: "Nodes",
		name: "nodes",
		type: "json",
		default: "[]",
		description: "Nodes that make up the workflow",
		routing: {
			send: {
				type: "body",
				property: "nodes",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"createWorkflow"
				]
			}
		}
	},
	{
		displayName: "Connections",
		name: "connections",
		type: "json",
		default: "{}",
		description: "Connections between nodes, keyed by source node name",
		routing: {
			send: {
				type: "body",
				property: "connections",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"createWorkflow"
				]
			}
		}
	},
	{
		displayName: "Settings",
		name: "settings",
		type: "json",
		default: "{}",
		routing: {
			send: {
				type: "body",
				property: "settings",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"createWorkflow"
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
					"workflow"
				],
				operation: [
					"createWorkflow"
				]
			}
		},
		options: [
			{
				displayName: "Description",
				name: "description",
				type: "string",
				default: "",
				description: "Description of the workflow",
				routing: {
					send: {
						type: "body",
						property: "description"
					}
				}
			},
			{
				displayName: "Node Groups",
				name: "nodeGroups",
				type: "json",
				default: "[]",
				description: "Visual groupings of nodes shown as frames on the canvas",
				routing: {
					send: {
						type: "body",
						property: "nodeGroups",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			},
			{
				displayName: "Parent Folder ID",
				name: "parentFolderId",
				type: "string",
				default: "",
				description: "ID of the folder to place the workflow in. Omit or null to place at the project root.",
				routing: {
					send: {
						type: "body",
						property: "parentFolderId"
					}
				}
			},
			{
				displayName: "Pin Data",
				name: "pinData",
				type: "json",
				default: "{}",
				description: "Pinned sample data for nodes, keyed by node name",
				routing: {
					send: {
						type: "body",
						property: "pinData",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			},
			{
				displayName: "Project ID",
				name: "projectId",
				type: "string",
				default: "",
				description: "Target project to create the workflow in. Defaults to the user's personal project.",
				routing: {
					send: {
						type: "body",
						property: "projectId"
					}
				}
			},
			{
				displayName: "Shared",
				name: "shared",
				type: "json",
				default: "[]",
				description: "Accepted for compatibility and ignored. The owner share is derived from the target project.",
				routing: {
					send: {
						type: "body",
						property: "shared",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			},
			{
				displayName: "Static Data",
				name: "staticData",
				type: "json",
				default: "{}",
				description: "Data the workflow keeps between executions",
				routing: {
					send: {
						type: "body",
						property: "staticData",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			}
		]
	},
	{
		displayName: "Workflow",
		name: "workflowId",
		type: "resourceLocator",
		default: {
			mode: "list",
			value: ""
		},
		description: "The ID of the workflow",
		modes: [
			{
				displayName: "From List",
				name: "list",
				type: "list",
				placeholder: "Select a Workflow...",
				initType: "workflow",
				typeOptions: {
					searchListMethod: "searchWorkflows",
					searchFilterRequired: false,
					searchable: true
				}
			},
			{
				displayName: "By URL",
				name: "url",
				type: "string",
				placeholder: "https://myinstance.app.n8n.cloud/workflow/1",
				validation: [
					{
						type: "regex",
						properties: {
							regex: ".*/workflow/([0-9a-zA-Z]{1,})",
							errorMessage: "Not a valid Workflow URL"
						}
					}
				],
				extractValue: {
					type: "regex",
					regex: ".*/workflow/([0-9a-zA-Z]{1,})"
				}
			},
			{
				displayName: "ID",
				name: "id",
				type: "string",
				validation: [
					{
						type: "regex",
						properties: {
							regex: "[0-9a-zA-Z]{1,}",
							errorMessage: "Not a valid Workflow ID"
						}
					}
				],
				placeholder: "1"
			}
		],
		routing: {
			request: {
				url: "=/workflows/{{ toPathSegment($value) }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"deleteWorkflow"
				]
			}
		}
	},
	{
		displayName: "Workflow",
		name: "workflowId",
		type: "resourceLocator",
		default: {
			mode: "list",
			value: ""
		},
		description: "The ID of the workflow",
		modes: [
			{
				displayName: "From List",
				name: "list",
				type: "list",
				placeholder: "Select a Workflow...",
				initType: "workflow",
				typeOptions: {
					searchListMethod: "searchWorkflows",
					searchFilterRequired: false,
					searchable: true
				}
			},
			{
				displayName: "By URL",
				name: "url",
				type: "string",
				placeholder: "https://myinstance.app.n8n.cloud/workflow/1",
				validation: [
					{
						type: "regex",
						properties: {
							regex: ".*/workflow/([0-9a-zA-Z]{1,})",
							errorMessage: "Not a valid Workflow URL"
						}
					}
				],
				extractValue: {
					type: "regex",
					regex: ".*/workflow/([0-9a-zA-Z]{1,})"
				}
			},
			{
				displayName: "ID",
				name: "id",
				type: "string",
				validation: [
					{
						type: "regex",
						properties: {
							regex: "[0-9a-zA-Z]{1,}",
							errorMessage: "Not a valid Workflow ID"
						}
					}
				],
				placeholder: "1"
			}
		],
		routing: {
			request: {
				url: "=/workflows/{{ toPathSegment($value) }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"getWorkflow"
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
					"workflow"
				],
				operation: [
					"getWorkflow"
				]
			}
		},
		options: [
			{
				displayName: "Exclude Pinned Data",
				name: "excludePinnedData",
				type: "boolean",
				default: false,
				routing: {
					send: {
						type: "query",
						property: "excludePinnedData",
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
								active: "={{ $request.qs?.[\"active\"] }}",
								isArchived: "={{ $request.qs?.[\"isArchived\"] }}",
								tags: "={{ $request.qs?.[\"tags\"] }}",
								name: "={{ $request.qs?.[\"name\"] }}",
								projectId: "={{ $request.qs?.[\"projectId\"] }}",
								excludePinnedData: "={{ $request.qs?.[\"excludePinnedData\"] }}",
								includeParentFolder: "={{ $request.qs?.[\"includeParentFolder\"] }}",
								sortBy: "={{ $request.qs?.[\"sortBy\"] }}",
								sortOrder: "={{ $request.qs?.[\"sortOrder\"] }}",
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
					"workflow"
				],
				operation: [
					"getWorkflows"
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
					"workflow"
				],
				operation: [
					"getWorkflows"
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
					"workflow"
				],
				operation: [
					"getWorkflows"
				]
			}
		},
		options: [
			{
				displayName: "Active",
				name: "active",
				type: "boolean",
				default: false,
				routing: {
					send: {
						type: "query",
						property: "active",
						value: "={{ String($value) }}"
					}
				}
			},
			{
				displayName: "Exclude Pinned Data",
				name: "excludePinnedData",
				type: "boolean",
				default: false,
				routing: {
					send: {
						type: "query",
						property: "excludePinnedData",
						value: "={{ String($value) }}"
					}
				}
			},
			{
				displayName: "Include Parent Folder",
				name: "includeParentFolder",
				type: "boolean",
				default: false,
				description: "Whether to add `parentFolder` to each workflow. `parentFolder` holds the ID of the folder that contains the workflow, or is `null` at the project root.",
				routing: {
					send: {
						type: "query",
						property: "includeParentFolder",
						value: "={{ String($value) }}"
					}
				}
			},
			{
				displayName: "Is Archived",
				name: "isArchived",
				type: "boolean",
				default: false,
				description: "Whether the workflows are archived. Leave this parameter unset to return archived and non-archived workflows.",
				routing: {
					send: {
						type: "query",
						property: "isArchived",
						value: "={{ String($value) }}"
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
						type: "query",
						property: "name"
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
			},
			{
				displayName: "Sort By",
				name: "sortBy",
				type: "options",
				default: "",
				options: [
					{
						name: "Active",
						value: "active"
					},
					{
						name: "Active Version ID",
						value: "activeVersionId"
					},
					{
						name: "Created At",
						value: "createdAt"
					},
					{
						name: "Description",
						value: "description"
					},
					{
						name: "ID",
						value: "id"
					},
					{
						name: "Is Archived",
						value: "isArchived"
					},
					{
						name: "Name",
						value: "name"
					},
					{
						name: "Source Workflow ID",
						value: "sourceWorkflowId"
					},
					{
						name: "Trigger Count",
						value: "triggerCount"
					},
					{
						name: "Updated At",
						value: "updatedAt"
					},
					{
						name: "Version Counter",
						value: "versionCounter"
					},
					{
						name: "Version ID",
						value: "versionId"
					}
				],
				description: "Workflow field to sort by. The default is the workflow ID. Sorting by `name` ignores letter case.",
				routing: {
					send: {
						type: "query",
						property: "sortBy"
					}
				}
			},
			{
				displayName: "Sort Order",
				name: "sortOrder",
				type: "options",
				default: "",
				options: [
					{
						name: "Asc",
						value: "asc"
					},
					{
						name: "Desc",
						value: "desc"
					}
				],
				description: "`asc` sorts ascending and `desc` sorts descending. The default is `asc`.",
				routing: {
					send: {
						type: "query",
						property: "sortOrder"
					}
				}
			},
			{
				displayName: "Tags",
				name: "tags",
				type: "string",
				default: "",
				routing: {
					send: {
						type: "query",
						property: "tags"
					}
				}
			}
		]
	},
	{
		displayName: "Workflow",
		name: "workflowId",
		type: "resourceLocator",
		default: {
			mode: "list",
			value: ""
		},
		description: "The ID of the workflow",
		modes: [
			{
				displayName: "From List",
				name: "list",
				type: "list",
				placeholder: "Select a Workflow...",
				initType: "workflow",
				typeOptions: {
					searchListMethod: "searchWorkflows",
					searchFilterRequired: false,
					searchable: true
				}
			},
			{
				displayName: "By URL",
				name: "url",
				type: "string",
				placeholder: "https://myinstance.app.n8n.cloud/workflow/1",
				validation: [
					{
						type: "regex",
						properties: {
							regex: ".*/workflow/([0-9a-zA-Z]{1,})",
							errorMessage: "Not a valid Workflow URL"
						}
					}
				],
				extractValue: {
					type: "regex",
					regex: ".*/workflow/([0-9a-zA-Z]{1,})"
				}
			},
			{
				displayName: "ID",
				name: "id",
				type: "string",
				validation: [
					{
						type: "regex",
						properties: {
							regex: "[0-9a-zA-Z]{1,}",
							errorMessage: "Not a valid Workflow ID"
						}
					}
				],
				placeholder: "1"
			}
		],
		routing: {
			request: {
				url: "=/workflows/{{ toPathSegment($value) }}/versions/{{ toPathSegment($parameter[\"workflowVersionId\"]) }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"getWorkflowVersion"
				]
			}
		}
	},
	{
		displayName: "Workflow Version ID",
		name: "workflowVersionId",
		type: "string",
		default: "",
		description: "The ID of the workflow version",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"getWorkflowVersion"
				]
			}
		}
	},
	{
		displayName: "Workflow",
		name: "workflowId",
		type: "resourceLocator",
		default: {
			mode: "list",
			value: ""
		},
		description: "The ID of the workflow",
		modes: [
			{
				displayName: "From List",
				name: "list",
				type: "list",
				placeholder: "Select a Workflow...",
				initType: "workflow",
				typeOptions: {
					searchListMethod: "searchWorkflows",
					searchFilterRequired: false,
					searchable: true
				}
			},
			{
				displayName: "By URL",
				name: "url",
				type: "string",
				placeholder: "https://myinstance.app.n8n.cloud/workflow/1",
				validation: [
					{
						type: "regex",
						properties: {
							regex: ".*/workflow/([0-9a-zA-Z]{1,})",
							errorMessage: "Not a valid Workflow URL"
						}
					}
				],
				extractValue: {
					type: "regex",
					regex: ".*/workflow/([0-9a-zA-Z]{1,})"
				}
			},
			{
				displayName: "ID",
				name: "id",
				type: "string",
				validation: [
					{
						type: "regex",
						properties: {
							regex: "[0-9a-zA-Z]{1,}",
							errorMessage: "Not a valid Workflow ID"
						}
					}
				],
				placeholder: "1"
			}
		],
		routing: {
			request: {
				url: "=/workflows/{{ toPathSegment($value) }}/publish"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"publishWorkflow"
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
					"workflow"
				],
				operation: [
					"publishWorkflow"
				]
			}
		},
		options: [
			{
				displayName: "Description",
				name: "description",
				type: "string",
				default: "",
				description: "Optional description for the workflow version during publication",
				routing: {
					send: {
						type: "body",
						property: "description"
					}
				}
			},
			{
				displayName: "Name",
				name: "name",
				type: "string",
				default: "",
				description: "Optional name for the workflow version during publication",
				routing: {
					send: {
						type: "body",
						property: "name"
					}
				}
			},
			{
				displayName: "Version ID",
				name: "versionId",
				type: "string",
				default: "",
				description: "The specific version ID to publish. If not provided, the latest version is used.",
				routing: {
					send: {
						type: "body",
						property: "versionId"
					}
				}
			}
		]
	},
	{
		displayName: "Workflow",
		name: "workflowId",
		type: "resourceLocator",
		default: {
			mode: "list",
			value: ""
		},
		description: "The ID of the workflow",
		modes: [
			{
				displayName: "From List",
				name: "list",
				type: "list",
				placeholder: "Select a Workflow...",
				initType: "workflow",
				typeOptions: {
					searchListMethod: "searchWorkflows",
					searchFilterRequired: false,
					searchable: true
				}
			},
			{
				displayName: "By URL",
				name: "url",
				type: "string",
				placeholder: "https://myinstance.app.n8n.cloud/workflow/1",
				validation: [
					{
						type: "regex",
						properties: {
							regex: ".*/workflow/([0-9a-zA-Z]{1,})",
							errorMessage: "Not a valid Workflow URL"
						}
					}
				],
				extractValue: {
					type: "regex",
					regex: ".*/workflow/([0-9a-zA-Z]{1,})"
				}
			},
			{
				displayName: "ID",
				name: "id",
				type: "string",
				validation: [
					{
						type: "regex",
						properties: {
							regex: "[0-9a-zA-Z]{1,}",
							errorMessage: "Not a valid Workflow ID"
						}
					}
				],
				placeholder: "1"
			}
		],
		routing: {
			request: {
				url: "=/workflows/{{ toPathSegment($value) }}/unpublish"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"unpublishWorkflow"
				]
			}
		}
	},
	{
		displayName: "Workflow",
		name: "workflowId",
		type: "resourceLocator",
		default: {
			mode: "list",
			value: ""
		},
		description: "The ID of the workflow",
		modes: [
			{
				displayName: "From List",
				name: "list",
				type: "list",
				placeholder: "Select a Workflow...",
				initType: "workflow",
				typeOptions: {
					searchListMethod: "searchWorkflows",
					searchFilterRequired: false,
					searchable: true
				}
			},
			{
				displayName: "By URL",
				name: "url",
				type: "string",
				placeholder: "https://myinstance.app.n8n.cloud/workflow/1",
				validation: [
					{
						type: "regex",
						properties: {
							regex: ".*/workflow/([0-9a-zA-Z]{1,})",
							errorMessage: "Not a valid Workflow URL"
						}
					}
				],
				extractValue: {
					type: "regex",
					regex: ".*/workflow/([0-9a-zA-Z]{1,})"
				}
			},
			{
				displayName: "ID",
				name: "id",
				type: "string",
				validation: [
					{
						type: "regex",
						properties: {
							regex: "[0-9a-zA-Z]{1,}",
							errorMessage: "Not a valid Workflow ID"
						}
					}
				],
				placeholder: "1"
			}
		],
		routing: {
			request: {
				url: "=/workflows/{{ toPathSegment($value) }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"updateWorkflow"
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
					"workflow"
				],
				operation: [
					"updateWorkflow"
				]
			}
		}
	},
	{
		displayName: "Nodes",
		name: "nodes",
		type: "json",
		default: "[]",
		description: "Nodes that make up the workflow",
		routing: {
			send: {
				type: "body",
				property: "nodes",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"updateWorkflow"
				]
			}
		}
	},
	{
		displayName: "Connections",
		name: "connections",
		type: "json",
		default: "{}",
		description: "Connections between nodes, keyed by source node name",
		routing: {
			send: {
				type: "body",
				property: "connections",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"updateWorkflow"
				]
			}
		}
	},
	{
		displayName: "Settings",
		name: "settings",
		type: "json",
		default: "{}",
		routing: {
			send: {
				type: "body",
				property: "settings",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"updateWorkflow"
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
					"workflow"
				],
				operation: [
					"updateWorkflow"
				]
			}
		},
		options: [
			{
				displayName: "Description",
				name: "description",
				type: "string",
				default: "",
				description: "Description of the workflow",
				routing: {
					send: {
						type: "body",
						property: "description"
					}
				}
			},
			{
				displayName: "Node Groups",
				name: "nodeGroups",
				type: "json",
				default: "[]",
				description: "Visual groupings of nodes shown as frames on the canvas",
				routing: {
					send: {
						type: "body",
						property: "nodeGroups",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			},
			{
				displayName: "Parent Folder ID",
				name: "parentFolderId",
				type: "string",
				default: "",
				description: "ID of the folder to move the workflow into. Pass null to move it to the project root; omit to leave its current folder unchanged.",
				routing: {
					send: {
						type: "body",
						property: "parentFolderId"
					}
				}
			},
			{
				displayName: "Pin Data",
				name: "pinData",
				type: "json",
				default: "{}",
				description: "Pinned sample data for nodes, keyed by node name",
				routing: {
					send: {
						type: "body",
						property: "pinData",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			},
			{
				displayName: "Publish If Active",
				name: "publishIfActive",
				type: "boolean",
				default: true,
				description: "Whether to publish the update if the workflow is currently published. Set to `false` to save the change as a draft on the existing published version instead of releasing it. Has no effect on a workflow that isn't currently published.",
				routing: {
					send: {
						type: "query",
						property: "publishIfActive",
						value: "={{ String($value) }}"
					}
				}
			},
			{
				displayName: "Shared",
				name: "shared",
				type: "json",
				default: "[]",
				description: "Accepted for compatibility and ignored. The owner share is derived from the target project.",
				routing: {
					send: {
						type: "body",
						property: "shared",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			},
			{
				displayName: "Static Data",
				name: "staticData",
				type: "json",
				default: "{}",
				description: "Data the workflow keeps between executions",
				routing: {
					send: {
						type: "body",
						property: "staticData",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			}
		]
	},
	{
		displayName: "Operation",
		name: "operation",
		type: "options",
		noDataExpression: true,
		displayOptions: {
			show: {
				resource: [
					"execution"
				]
			}
		},
		options: [
			{
				name: "Delete an Execution",
				value: "deleteExecution",
				action: "Delete an execution",
				routing: {
					request: {
						method: "DELETE",
						url: "=/executions/{{ toPathSegment($parameter[\"executionId\"]) }}"
					}
				}
			},
			{
				name: "Retrieve All Executions",
				value: "getExecutions",
				action: "Retrieve all executions",
				routing: {
					request: {
						method: "GET",
						url: "/executions"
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
				name: "Retrieve an Execution",
				value: "getExecution",
				action: "Retrieve an execution",
				routing: {
					request: {
						method: "GET",
						url: "=/executions/{{ toPathSegment($parameter[\"executionId\"]) }}"
					}
				}
			}
		],
		default: "getExecutions"
	},
	{
		displayName: "Execution ID",
		name: "executionId",
		type: "string",
		default: "",
		description: "The ID of the execution",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"execution"
				],
				operation: [
					"deleteExecution"
				]
			}
		}
	},
	{
		displayName: "Execution ID",
		name: "executionId",
		type: "string",
		default: "",
		description: "The ID of the execution",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"execution"
				],
				operation: [
					"getExecution"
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
					"execution"
				],
				operation: [
					"getExecution"
				]
			}
		},
		options: [
			{
				displayName: "Ignore Data Size Limit",
				name: "ignoreDataSizeLimit",
				type: "boolean",
				default: false,
				description: "Whether to return the full execution data even if it exceeds the configured size limit (EXECUTIONS_DATA_MAX_DISPLAY_SIZE). Oversized executions are otherwise returned without their data.",
				routing: {
					send: {
						type: "query",
						property: "ignoreDataSizeLimit",
						value: "={{ String($value) }}"
					}
				}
			},
			{
				displayName: "Include Data",
				name: "includeData",
				type: "boolean",
				default: false,
				description: "Whether or not to include the execution's detailed data",
				routing: {
					send: {
						type: "query",
						property: "includeData",
						value: "={{ String($value) }}"
					}
				}
			},
			{
				displayName: "Redact Execution Data",
				name: "redactExecutionData",
				type: "boolean",
				default: true,
				description: "Whether to redact execution data. When `true`, execution output data is always redacted. When `false`, requests unredacted (revealed) data — requires the `execution:reveal` scope. When omitted, follows the workflow redaction policy.",
				routing: {
					send: {
						type: "query",
						property: "redactExecutionData",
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
								includeData: "={{ $request.qs?.[\"includeData\"] }}",
								ignoreDataSizeLimit: "={{ $request.qs?.[\"ignoreDataSizeLimit\"] }}",
								redactExecutionData: "={{ $request.qs?.[\"redactExecutionData\"] }}",
								status: "={{ $request.qs?.[\"status\"] }}",
								workflowId: "={{ $request.qs?.[\"workflowId\"] }}",
								projectId: "={{ $request.qs?.[\"projectId\"] }}",
								startedAfter: "={{ $request.qs?.[\"startedAfter\"] }}",
								startedBefore: "={{ $request.qs?.[\"startedBefore\"] }}",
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
					"execution"
				],
				operation: [
					"getExecutions"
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
					"execution"
				],
				operation: [
					"getExecutions"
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
					"execution"
				],
				operation: [
					"getExecutions"
				]
			}
		},
		options: [
			{
				displayName: "Ignore Data Size Limit",
				name: "ignoreDataSizeLimit",
				type: "boolean",
				default: false,
				description: "Whether to return the full execution data even if it exceeds the configured size limit (EXECUTIONS_DATA_MAX_DISPLAY_SIZE). Oversized executions are otherwise returned without their data.",
				routing: {
					send: {
						type: "query",
						property: "ignoreDataSizeLimit",
						value: "={{ String($value) }}"
					}
				}
			},
			{
				displayName: "Include Data",
				name: "includeData",
				type: "boolean",
				default: false,
				description: "Whether or not to include the execution's detailed data",
				routing: {
					send: {
						type: "query",
						property: "includeData",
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
			},
			{
				displayName: "Redact Execution Data",
				name: "redactExecutionData",
				type: "boolean",
				default: true,
				description: "Whether to redact execution data. When `true`, execution output data is always redacted. When `false`, requests unredacted (revealed) data — requires the `execution:reveal` scope. When omitted, follows the workflow redaction policy.",
				routing: {
					send: {
						type: "query",
						property: "redactExecutionData",
						value: "={{ String($value) }}"
					}
				}
			},
			{
				displayName: "Started After",
				name: "startedAfter",
				type: "dateTime",
				default: "",
				hint: "Uses the workflow timezone",
				description: "Only return executions that started after this time",
				routing: {
					send: {
						type: "query",
						property: "startedAfter",
						value: "={{ $value ? DateTime.fromISO($value).toISO() : undefined }}"
					}
				}
			},
			{
				displayName: "Started Before",
				name: "startedBefore",
				type: "dateTime",
				default: "",
				hint: "Uses the workflow timezone",
				description: "Only return executions that started before this time",
				routing: {
					send: {
						type: "query",
						property: "startedBefore",
						value: "={{ $value ? DateTime.fromISO($value).toISO() : undefined }}"
					}
				}
			},
			{
				displayName: "Status",
				name: "status",
				type: "options",
				default: "success",
				options: [
					{
						name: "Canceled",
						value: "canceled"
					},
					{
						name: "Crashed",
						value: "crashed"
					},
					{
						name: "Error",
						value: "error"
					},
					{
						name: "New",
						value: "new"
					},
					{
						name: "Running",
						value: "running"
					},
					{
						name: "Success",
						value: "success"
					},
					{
						name: "Unknown",
						value: "unknown"
					},
					{
						name: "Waiting",
						value: "waiting"
					}
				],
				description: "Status to filter the executions by",
				routing: {
					send: {
						type: "query",
						property: "status"
					}
				}
			},
			{
				displayName: "Workflow",
				name: "workflowId",
				type: "resourceLocator",
				default: {
					mode: "list",
					value: ""
				},
				description: "Workflow to filter the executions by",
				modes: [
					{
						displayName: "From List",
						name: "list",
						type: "list",
						placeholder: "Select a Workflow...",
						initType: "workflow",
						typeOptions: {
							searchListMethod: "searchWorkflows",
							searchFilterRequired: false,
							searchable: true
						}
					},
					{
						displayName: "By URL",
						name: "url",
						type: "string",
						placeholder: "https://myinstance.app.n8n.cloud/workflow/1",
						validation: [
							{
								type: "regex",
								properties: {
									regex: ".*/workflow/([0-9a-zA-Z]{1,})",
									errorMessage: "Not a valid Workflow URL"
								}
							}
						],
						extractValue: {
							type: "regex",
							regex: ".*/workflow/([0-9a-zA-Z]{1,})"
						}
					},
					{
						displayName: "ID",
						name: "id",
						type: "string",
						validation: [
							{
								type: "regex",
								properties: {
									regex: "[0-9a-zA-Z]{1,}",
									errorMessage: "Not a valid Workflow ID"
								}
							}
						],
						placeholder: "1"
					}
				],
				routing: {
					send: {
						type: "query",
						property: "workflowId"
					}
				}
			}
		]
	},
	{
		displayName: "Operation",
		name: "operation",
		type: "options",
		noDataExpression: true,
		displayOptions: {
			show: {
				resource: [
					"audit"
				]
			}
		},
		options: [
			{
				name: "Generate an Audit",
				value: "generateAudit",
				action: "Generate an audit",
				routing: {
					request: {
						method: "POST",
						url: "/audit"
					}
				}
			}
		],
		default: "generateAudit"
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
					"audit"
				],
				operation: [
					"generateAudit"
				]
			}
		},
		options: [
			{
				displayName: "Categories",
				name: "categories",
				type: "multiOptions",
				default: [],
				options: [
					{
						name: "Credentials",
						value: "credentials"
					},
					{
						name: "Database",
						value: "database"
					},
					{
						name: "Filesystem",
						value: "filesystem"
					},
					{
						name: "Instance",
						value: "instance"
					},
					{
						name: "Nodes",
						value: "nodes"
					}
				],
				routing: {
					send: {
						type: "body",
						property: "additionalOptions.categories"
					}
				}
			},
			{
				displayName: "Days Abandoned Workflow",
				name: "daysAbandonedWorkflow",
				type: "number",
				default: 90,
				description: "Days for a workflow to be considered abandoned if not executed",
				routing: {
					send: {
						type: "body",
						property: "additionalOptions.daysAbandonedWorkflow"
					}
				}
			}
		]
	},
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
				name: "Get User by ID/Email",
				value: "getUser",
				action: "Get user by ID/Email",
				routing: {
					request: {
						method: "GET",
						url: "=/users/{{ toPathSegment($parameter[\"userId\"]) }}"
					}
				}
			}
		],
		default: "getUser"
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
	}
];
