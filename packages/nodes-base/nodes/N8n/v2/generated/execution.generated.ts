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
	}
];
