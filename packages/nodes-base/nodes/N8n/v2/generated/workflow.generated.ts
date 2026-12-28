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
					"workflow"
				]
			}
		},
		options: [
			{
				name: "Archive a Workflow",
				value: "archiveWorkflow",
				action: "Archive a workflow",
				routing: {
					request: {
						method: "POST"
					}
				}
			},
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
				name: "Get Workflow Tags",
				value: "getWorkflowTags",
				action: "Get workflow tags",
				routing: {
					request: {
						method: "GET"
					}
				}
			},
			{
				name: "List Workflow Dependencies",
				value: "getWorkflowDependencies",
				action: "List workflow dependencies",
				routing: {
					request: {
						method: "GET"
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
				name: "Retrieve the Publication Status of a Workflow",
				value: "getWorkflowPublicationStatus",
				action: "Retrieve the publication status of a workflow",
				routing: {
					request: {
						method: "GET"
					}
				}
			},
			{
				name: "Retrieve Workflow Version History",
				value: "getWorkflowHistory",
				action: "Retrieve workflow version history",
				routing: {
					request: {
						method: "GET"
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
				name: "Transfer a Workflow to Another Project",
				value: "transferWorkflow",
				action: "Transfer a workflow to another project",
				routing: {
					request: {
						method: "PUT"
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
				name: "Unarchive a Workflow",
				value: "unarchiveWorkflow",
				action: "Unarchive a workflow",
				routing: {
					request: {
						method: "POST"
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
			},
			{
				name: "Update Tags of a Workflow",
				value: "updateWorkflowTags",
				action: "Update tags of a workflow",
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
				url: "=/workflows/{{ toPathSegment($value) }}/archive"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"archiveWorkflow"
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
				displayName: "Custom Fields",
				name: "customFields",
				type: "json",
				default: "{}",
				description: "Custom field values to set, keyed by custom field key. Keys that are not in the map stay unchanged. A value is an option or user ID, or an object with an option or user ID or an option label. A multi-select takes an array. `null` clears the value. Ignored when custom fields are disabled.",
				routing: {
					send: {
						type: "body",
						property: "customFields",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			},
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
				url: "=/workflows/{{ toPathSegment($value) }}/dependencies"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"getWorkflowDependencies"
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
					"workflow"
				],
				operation: [
					"getWorkflowDependencies"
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
					"getWorkflowDependencies"
				],
				returnAll: [
					false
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
				url: "=/workflows/{{ toPathSegment($value) }}/history"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"getWorkflowHistory"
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
					"workflow"
				],
				operation: [
					"getWorkflowHistory"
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
					"getWorkflowHistory"
				],
				returnAll: [
					false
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
				url: "=/workflows/{{ toPathSegment($value) }}/publication-status"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"getWorkflowPublicationStatus"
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
								active: "={{ $request.qs?.[\"active\"] }}",
								isArchived: "={{ $request.qs?.[\"isArchived\"] }}",
								tags: "={{ $request.qs?.[\"tags\"] }}",
								name: "={{ $request.qs?.[\"name\"] }}",
								projectId: "={{ $request.qs?.[\"projectId\"] }}",
								excludePinnedData: "={{ $request.qs?.[\"excludePinnedData\"] }}",
								includeParentFolder: "={{ $request.qs?.[\"includeParentFolder\"] }}",
								sortBy: "={{ $request.qs?.[\"sortBy\"] }}",
								sortOrder: "={{ $request.qs?.[\"sortOrder\"] }}",
								customFields: "={{ $request.qs?.[\"customFields\"] }}",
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
				displayName: "Custom Fields",
				name: "customFields",
				type: "string",
				default: "",
				description: "Filter by custom field values. A JSON object from custom field key to the value to match, for example `{\"department\":\"Finance\"}`. A value matches an option label (case-insensitive), an option ID in an `{ id }` object, or a user ID. All keys must match. Ignored when custom fields are disabled.",
				routing: {
					send: {
						type: "query",
						property: "customFields"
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
				url: "=/workflows/{{ toPathSegment($value) }}/tags"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"getWorkflowTags"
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
				url: "=/workflows/{{ toPathSegment($value) }}/transfer"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"transferWorkflow"
				]
			}
		}
	},
	{
		displayName: "Destination Project ID",
		name: "destinationProjectId",
		type: "string",
		default: "",
		routing: {
			send: {
				type: "body",
				property: "destinationProjectId"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"transferWorkflow"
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
				url: "=/workflows/{{ toPathSegment($value) }}/unarchive"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"unarchiveWorkflow"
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
				displayName: "Custom Fields",
				name: "customFields",
				type: "json",
				default: "{}",
				description: "Custom field values to set, keyed by custom field key. Keys that are not in the map stay unchanged. A value is an option or user ID, or an object with an option or user ID or an option label. A multi-select takes an array. `null` clears the value. Ignored when custom fields are disabled.",
				routing: {
					send: {
						type: "body",
						property: "customFields",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			},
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
				url: "=/workflows/{{ toPathSegment($value) }}/tags"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"updateWorkflowTags"
				]
			}
		}
	},
	{
		displayName: "Tags",
		name: "body",
		type: "json",
		default: "[]",
		hint: "Replaces all tags of the workflow, for example [{\"id\": \"2tUt1wbLX592XDdX\"}]",
		routing: {
			request: {
				body: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"workflow"
				],
				operation: [
					"updateWorkflowTags"
				]
			}
		}
	}
];
