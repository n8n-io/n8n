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
					"agent"
				]
			}
		},
		options: [
			{
				name: "Archive an Agent",
				value: "archiveAgent",
				action: "Archive an agent",
				routing: {
					request: {
						method: "POST",
						url: "=/agents/{{ toPathSegment($parameter[\"agentId\"]) }}/archive"
					}
				}
			},
			{
				name: "Create an Agent",
				value: "createAgent",
				action: "Create an agent",
				routing: {
					request: {
						method: "POST",
						url: "/agents"
					}
				}
			},
			{
				name: "Delete an Agent",
				value: "deleteAgent",
				action: "Delete an agent",
				routing: {
					request: {
						method: "DELETE",
						url: "=/agents/{{ toPathSegment($parameter[\"agentId\"]) }}"
					}
				}
			},
			{
				name: "List Agent Executions",
				value: "listAgentExecutions",
				action: "List agent executions",
				routing: {
					request: {
						method: "GET",
						url: "=/agents/{{ toPathSegment($parameter[\"agentId\"]) }}/executions"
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
				name: "List Agents",
				value: "listAgents",
				action: "List agents",
				routing: {
					request: {
						method: "GET",
						url: "/agents"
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
				name: "Publish an Agent",
				value: "publishAgent",
				action: "Publish an agent",
				routing: {
					request: {
						method: "POST",
						url: "=/agents/{{ toPathSegment($parameter[\"agentId\"]) }}/publish"
					}
				}
			},
			{
				name: "Retrieve Agent Version History",
				value: "listAgentVersions",
				action: "Retrieve agent version history",
				routing: {
					request: {
						method: "GET",
						url: "=/agents/{{ toPathSegment($parameter[\"agentId\"]) }}/versions"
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
				name: "Retrieve an Agent",
				value: "getAgent",
				action: "Retrieve an agent",
				routing: {
					request: {
						method: "GET",
						url: "=/agents/{{ toPathSegment($parameter[\"agentId\"]) }}"
					}
				}
			},
			{
				name: "Retrieve an Agent Version",
				value: "getAgentVersion",
				action: "Retrieve an agent version",
				routing: {
					request: {
						method: "GET",
						url: "=/agents/{{ toPathSegment($parameter[\"agentId\"]) }}/versions/{{ toPathSegment($parameter[\"versionId\"]) }}"
					}
				}
			},
			{
				name: "Run an Agent",
				value: "runAgent",
				action: "Run an agent",
				routing: {
					request: {
						method: "POST",
						url: "=/agents/{{ toPathSegment($parameter[\"agentId\"]) }}/run"
					}
				}
			},
			{
				name: "Stop an Agent Run",
				value: "stopAgentExecution",
				action: "Stop an agent run",
				routing: {
					request: {
						method: "POST",
						url: "=/agents/{{ toPathSegment($parameter[\"agentId\"]) }}/executions/{{ toPathSegment($parameter[\"executionId\"]) }}/stop"
					}
				}
			},
			{
				name: "Unarchive an Agent",
				value: "unarchiveAgent",
				action: "Unarchive an agent",
				routing: {
					request: {
						method: "POST",
						url: "=/agents/{{ toPathSegment($parameter[\"agentId\"]) }}/unarchive"
					}
				}
			},
			{
				name: "Unpublish an Agent",
				value: "unpublishAgent",
				action: "Unpublish an agent",
				routing: {
					request: {
						method: "POST",
						url: "=/agents/{{ toPathSegment($parameter[\"agentId\"]) }}/unpublish"
					}
				}
			},
			{
				name: "Update an Agent",
				value: "updateAgent",
				action: "Update an agent",
				routing: {
					request: {
						method: "PUT",
						url: "=/agents/{{ toPathSegment($parameter[\"agentId\"]) }}"
					}
				}
			}
		],
		default: "listAgents"
	},
	{
		displayName: "Agent ID",
		name: "agentId",
		type: "string",
		default: "",
		description: "The ID of the agent",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"agent"
				],
				operation: [
					"archiveAgent"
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
					"agent"
				],
				operation: [
					"createAgent"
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
					"agent"
				],
				operation: [
					"createAgent"
				]
			}
		},
		options: [
			{
				displayName: "Available In MCP",
				name: "availableInMCP",
				type: "boolean",
				default: false,
				routing: {
					send: {
						type: "body",
						property: "availableInMCP"
					}
				}
			},
			{
				displayName: "Config",
				name: "config",
				type: "json",
				default: "{}",
				description: "Agent configuration. Set name, model, and instructions. An empty model creates an unconfigured draft.",
				routing: {
					send: {
						type: "body",
						property: "config",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			},
			{
				displayName: "Custom Fields",
				name: "customFields",
				type: "json",
				default: "{}",
				description: "Custom field values to set, keyed by custom field key. Keys that are not in the map stay unchanged. A value is an option or user ID, or an object with an option or user ID or an option label. A multi-select takes an array. `null` clears the value. The API validates this field even when custom fields are disabled. If disabled, it does not apply the values.",
				routing: {
					send: {
						type: "body",
						property: "customFields",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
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
				displayName: "Project ID",
				name: "projectId",
				type: "string",
				default: "",
				routing: {
					send: {
						type: "body",
						property: "projectId"
					}
				}
			},
			{
				displayName: "Tools",
				name: "tools",
				type: "json",
				default: "{}",
				routing: {
					send: {
						type: "body",
						property: "tools",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			}
		]
	},
	{
		displayName: "Agent ID",
		name: "agentId",
		type: "string",
		default: "",
		description: "The ID of the agent",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"agent"
				],
				operation: [
					"deleteAgent"
				]
			}
		}
	},
	{
		displayName: "Agent ID",
		name: "agentId",
		type: "string",
		default: "",
		description: "The ID of the agent",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"agent"
				],
				operation: [
					"getAgent"
				]
			}
		}
	},
	{
		displayName: "Agent ID",
		name: "agentId",
		type: "string",
		default: "",
		description: "The ID of the agent",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"agent"
				],
				operation: [
					"getAgentVersion"
				]
			}
		}
	},
	{
		displayName: "Version ID",
		name: "versionId",
		type: "string",
		default: "",
		description: "The ID of the agent version",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"agent"
				],
				operation: [
					"getAgentVersion"
				]
			}
		}
	},
	{
		displayName: "Agent ID",
		name: "agentId",
		type: "string",
		default: "",
		description: "The ID of the agent",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"agent"
				],
				operation: [
					"listAgentExecutions"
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
								sessionId: "={{ $request.qs?.[\"sessionId\"] }}",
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
					"agent"
				],
				operation: [
					"listAgentExecutions"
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
					"agent"
				],
				operation: [
					"listAgentExecutions"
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
					"agent"
				],
				operation: [
					"listAgentExecutions"
				]
			}
		},
		options: [
			{
				displayName: "Session ID",
				name: "sessionId",
				type: "string",
				default: "",
				routing: {
					send: {
						type: "query",
						property: "sessionId"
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
						name: "Awaiting",
						value: "awaiting"
					},
					{
						name: "Cancelled",
						value: "cancelled"
					},
					{
						name: "Error",
						value: "error"
					},
					{
						name: "Interrupted",
						value: "interrupted"
					},
					{
						name: "Running",
						value: "running"
					},
					{
						name: "Success",
						value: "success"
					}
				],
				routing: {
					send: {
						type: "query",
						property: "status"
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
								projectId: "={{ $request.qs?.[\"projectId\"] }}",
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
					"agent"
				],
				operation: [
					"listAgents"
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
					"agent"
				],
				operation: [
					"listAgents"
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
					"agent"
				],
				operation: [
					"listAgents"
				]
			}
		},
		options: [
			{
				displayName: "Custom Fields",
				name: "customFields",
				type: "string",
				default: "",
				description: "Filter by custom field values. A JSON object from custom field key to the value to match, for example `{\"department\":\"Finance\"}`. A value matches an option label (case-insensitive), an option ID in an object, or a user ID. All keys must match. The API validates this parameter even when custom fields are disabled. If disabled, it does not apply the filter.",
				routing: {
					send: {
						type: "query",
						property: "customFields"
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
	},
	{
		displayName: "Agent ID",
		name: "agentId",
		type: "string",
		default: "",
		description: "The ID of the agent",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"agent"
				],
				operation: [
					"listAgentVersions"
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
					"agent"
				],
				operation: [
					"listAgentVersions"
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
					"agent"
				],
				operation: [
					"listAgentVersions"
				],
				returnAll: [
					false
				]
			}
		}
	},
	{
		displayName: "Agent ID",
		name: "agentId",
		type: "string",
		default: "",
		description: "The ID of the agent",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"agent"
				],
				operation: [
					"publishAgent"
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
					"agent"
				],
				operation: [
					"publishAgent"
				]
			}
		},
		options: [
			{
				displayName: "Version ID",
				name: "versionId",
				type: "string",
				default: "",
				description: "The saved version to publish. Omit this field to publish the current draft.",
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
		displayName: "Agent ID",
		name: "agentId",
		type: "string",
		default: "",
		description: "The ID of the agent",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"agent"
				],
				operation: [
					"runAgent"
				]
			}
		}
	},
	{
		displayName: "Message",
		name: "message",
		type: "string",
		default: "",
		description: "The message to send to the agent",
		routing: {
			send: {
				type: "body",
				property: "message"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"agent"
				],
				operation: [
					"runAgent"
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
					"agent"
				],
				operation: [
					"runAgent"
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
				displayName: "Session ID",
				name: "sessionId",
				type: "string",
				default: "",
				description: "The session to continue",
				routing: {
					send: {
						type: "body",
						property: "sessionId"
					}
				}
			}
		]
	},
	{
		displayName: "Agent ID",
		name: "agentId",
		type: "string",
		default: "",
		description: "The ID of the agent",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"agent"
				],
				operation: [
					"stopAgentExecution"
				]
			}
		}
	},
	{
		displayName: "Execution ID",
		name: "executionId",
		type: "string",
		default: "",
		description: "The ID of the agent execution",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"agent"
				],
				operation: [
					"stopAgentExecution"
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
					"agent"
				],
				operation: [
					"stopAgentExecution"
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
		displayName: "Agent ID",
		name: "agentId",
		type: "string",
		default: "",
		description: "The ID of the agent",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"agent"
				],
				operation: [
					"unarchiveAgent"
				]
			}
		}
	},
	{
		displayName: "Agent ID",
		name: "agentId",
		type: "string",
		default: "",
		description: "The ID of the agent",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"agent"
				],
				operation: [
					"unpublishAgent"
				]
			}
		}
	},
	{
		displayName: "Agent ID",
		name: "agentId",
		type: "string",
		default: "",
		description: "The ID of the agent",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"agent"
				],
				operation: [
					"updateAgent"
				]
			}
		}
	},
	{
		displayName: "Config",
		name: "config",
		type: "json",
		default: "{}",
		hint: "Also add Config Hash from Retrieve an Agent in the options. Without it, the update fails.",
		routing: {
			send: {
				type: "body",
				property: "config",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"agent"
				],
				operation: [
					"updateAgent"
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
					"agent"
				],
				operation: [
					"updateAgent"
				]
			}
		},
		options: [
			{
				displayName: "Base Config Hash",
				name: "baseConfigHash",
				type: "string",
				default: "",
				description: "The concurrency token. Send the `configHash` value from the retrieve operation without changes, also when it is `null`. If the request contains this field, the server uses it and ignores `configHash`, also when this field is empty. A stale token returns a conflict.",
				routing: {
					send: {
						type: "body",
						property: "baseConfigHash"
					}
				}
			},
			{
				displayName: "Config Hash",
				name: "configHash",
				type: "string",
				default: "",
				description: "The concurrency token that the retrieve operation returns. Send it without changes, also when it is `null`. The server uses this field only when the request does not contain `baseConfigHash`.",
				routing: {
					send: {
						type: "body",
						property: "configHash"
					}
				}
			},
			{
				displayName: "Custom Fields",
				name: "customFields",
				type: "json",
				default: "{}",
				description: "Custom field values to set, keyed by custom field key. Keys that are not in the map stay unchanged. A value is an option or user ID, or an object with an option or user ID or an option label. A multi-select takes an array. `null` clears the value. The API validates this field even when custom fields are disabled. If disabled, it does not apply the values.",
				routing: {
					send: {
						type: "body",
						property: "customFields",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			}
		]
	}
];
