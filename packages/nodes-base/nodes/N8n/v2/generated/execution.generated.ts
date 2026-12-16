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
				name: "Get Execution Tags",
				value: "getExecutionTags",
				action: "Get execution tags",
				routing: {
					request: {
						method: "GET",
						url: "=/executions/{{ toPathSegment($parameter[\"executionId\"]) }}/tags"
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
			},
			{
				name: "Retry an Execution",
				value: "retryExecution",
				action: "Retry an execution",
				routing: {
					request: {
						method: "POST",
						url: "=/executions/{{ toPathSegment($parameter[\"executionId\"]) }}/retry"
					}
				}
			},
			{
				name: "Stop an Execution",
				value: "stopExecution",
				action: "Stop an execution",
				routing: {
					request: {
						method: "POST",
						url: "=/executions/{{ toPathSegment($parameter[\"executionId\"]) }}/stop"
					}
				}
			},
			{
				name: "Stop Multiple Executions",
				value: "stopManyExecutions",
				action: "Stop multiple executions",
				routing: {
					request: {
						method: "POST",
						url: "/executions/stop"
					}
				}
			},
			{
				name: "Update Tags of an Execution",
				value: "updateExecutionTags",
				action: "Update tags of an execution",
				routing: {
					request: {
						method: "PUT",
						url: "=/executions/{{ toPathSegment($parameter[\"executionId\"]) }}/tags"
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
					"getExecutionTags"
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
					"retryExecution"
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
					"retryExecution"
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
				displayName: "Load Workflow",
				name: "loadWorkflow",
				type: "boolean",
				default: false,
				description: "Whether to load the currently saved workflow to execute instead of the one saved at the time of the execution. If set to true, it will retry with the latest version of the workflow.",
				routing: {
					send: {
						type: "body",
						property: "loadWorkflow"
					}
				}
			}
		]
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
					"stopExecution"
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
					"stopExecution"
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
		displayName: "Status",
		name: "status",
		type: "multiOptions",
		default: [],
		options: [
			{
				name: "Queued",
				value: "queued"
			},
			{
				name: "Running",
				value: "running"
			},
			{
				name: "Waiting",
				value: "waiting"
			}
		],
		description: "Array of execution statuses to stop. Must include at least one status.",
		routing: {
			send: {
				type: "body",
				property: "status"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"execution"
				],
				operation: [
					"stopManyExecutions"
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
					"stopManyExecutions"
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
				displayName: "Started After",
				name: "startedAfter",
				type: "dateTime",
				default: "",
				hint: "Uses the workflow timezone",
				description: "Only stop executions that started after this time",
				routing: {
					send: {
						type: "body",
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
				description: "Only stop executions that started before this time",
				routing: {
					send: {
						type: "body",
						property: "startedBefore",
						value: "={{ $value ? DateTime.fromISO($value).toISO() : undefined }}"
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
				description: "Optional workflow ID to filter executions. If not provided, will stop executions across all accessible workflows. The literal value `all` has the same effect as omitting it.",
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
						type: "body",
						property: "workflowId"
					}
				}
			}
		]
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
					"updateExecutionTags"
				]
			}
		}
	},
	{
		displayName: "Tags",
		name: "body",
		type: "json",
		default: "[]",
		hint: "Replaces all tags of the execution, for example [{\"id\": \"2tUt1wbLX592XDdX\"}]",
		routing: {
			request: {
				body: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"execution"
				],
				operation: [
					"updateExecutionTags"
				]
			}
		}
	}
];
