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
					"evaluation"
				]
			}
		},
		options: [
			{
				name: "Cancel a Test Run",
				value: "cancelTestRun",
				action: "Cancel a test run",
				routing: {
					request: {
						method: "POST"
					}
				}
			},
			{
				name: "Retrieve a Test Run",
				value: "getTestRun",
				action: "Retrieve a test run",
				routing: {
					request: {
						method: "GET"
					}
				}
			},
			{
				name: "Retrieve Test Run Cases",
				value: "getTestCases",
				action: "Retrieve test run cases",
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
				name: "Retrieve Test Runs",
				value: "getTestRuns",
				action: "Retrieve test runs",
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
				name: "Trigger a Test Run",
				value: "createTestRun",
				action: "Trigger a test run",
				routing: {
					request: {
						method: "POST"
					}
				}
			}
		],
		default: "getTestRuns"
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
				url: "=/workflows/{{ toPathSegment($value) }}/test-runs/{{ toPathSegment($parameter[\"runId\"]) }}/cancel"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"evaluation"
				],
				operation: [
					"cancelTestRun"
				]
			}
		}
	},
	{
		displayName: "Run ID",
		name: "runId",
		type: "string",
		default: "",
		description: "The ID of the test run",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"evaluation"
				],
				operation: [
					"cancelTestRun"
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
					"evaluation"
				],
				operation: [
					"cancelTestRun"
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
				url: "=/workflows/{{ toPathSegment($value) }}/test-runs"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"evaluation"
				],
				operation: [
					"createTestRun"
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
					"evaluation"
				],
				operation: [
					"createTestRun"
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
				url: "=/workflows/{{ toPathSegment($value) }}/test-runs/{{ toPathSegment($parameter[\"runId\"]) }}/test-cases"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"evaluation"
				],
				operation: [
					"getTestCases"
				]
			}
		}
	},
	{
		displayName: "Run ID",
		name: "runId",
		type: "string",
		default: "",
		description: "The ID of the test run",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"evaluation"
				],
				operation: [
					"getTestCases"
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
					"evaluation"
				],
				operation: [
					"getTestCases"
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
					"evaluation"
				],
				operation: [
					"getTestCases"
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
				url: "=/workflows/{{ toPathSegment($value) }}/test-runs/{{ toPathSegment($parameter[\"runId\"]) }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"evaluation"
				],
				operation: [
					"getTestRun"
				]
			}
		}
	},
	{
		displayName: "Run ID",
		name: "runId",
		type: "string",
		default: "",
		description: "The ID of the test run",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"evaluation"
				],
				operation: [
					"getTestRun"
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
				url: "=/workflows/{{ toPathSegment($value) }}/test-runs"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"evaluation"
				],
				operation: [
					"getTestRuns"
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
								status: "={{ $request.qs?.[\"status\"] }}",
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
					"evaluation"
				],
				operation: [
					"getTestRuns"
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
					"evaluation"
				],
				operation: [
					"getTestRuns"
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
					"evaluation"
				],
				operation: [
					"getTestRuns"
				]
			}
		},
		options: [
			{
				displayName: "Status",
				name: "status",
				type: "options",
				default: "completed",
				options: [
					{
						name: "Cancelled",
						value: "cancelled"
					},
					{
						name: "Completed",
						value: "completed"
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
					}
				],
				description: "Status to filter the test runs by",
				routing: {
					send: {
						type: "query",
						property: "status"
					}
				}
			}
		]
	}
];
