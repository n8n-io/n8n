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
					"variable"
				]
			}
		},
		options: [
			{
				name: "Create a Variable",
				value: "createVariable",
				action: "Create a variable",
				routing: {
					request: {
						method: "POST",
						url: "/variables"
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
				name: "Delete a Variable",
				value: "deleteVariable",
				action: "Delete a variable",
				routing: {
					request: {
						method: "DELETE",
						url: "=/variables/{{ toPathSegment($parameter[\"variableId\"]) }}"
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
				name: "Retrieve Variables",
				value: "getVariables",
				action: "Retrieve variables",
				routing: {
					request: {
						method: "GET",
						url: "/variables"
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
				name: "Update a Variable",
				value: "updateVariable",
				action: "Update a variable",
				routing: {
					request: {
						method: "PUT",
						url: "=/variables/{{ toPathSegment($parameter[\"variableId\"]) }}"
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
		default: "getVariables"
	},
	{
		displayName: "Key",
		name: "key",
		type: "string",
		default: "",
		routing: {
			send: {
				type: "body",
				property: "key"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"variable"
				],
				operation: [
					"createVariable"
				]
			}
		}
	},
	{
		displayName: "Value",
		name: "value",
		type: "string",
		default: "",
		routing: {
			send: {
				type: "body",
				property: "value"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"variable"
				],
				operation: [
					"createVariable"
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
					"variable"
				],
				operation: [
					"createVariable"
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
			}
		]
	},
	{
		displayName: "Variable ID",
		name: "variableId",
		type: "string",
		default: "",
		description: "The ID of the variable",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"variable"
				],
				operation: [
					"deleteVariable"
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
								projectId: "={{ $request.qs?.[\"projectId\"] }}",
								state: "={{ $request.qs?.[\"state\"] }}",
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
					"variable"
				],
				operation: [
					"getVariables"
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
					"variable"
				],
				operation: [
					"getVariables"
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
					"variable"
				],
				operation: [
					"getVariables"
				]
			}
		},
		options: [
			{
				displayName: "Project ID",
				name: "projectId",
				type: "string",
				default: "",
				description: "Return only the variables of this project. Use `null` to return only global variables.",
				routing: {
					send: {
						type: "query",
						property: "projectId"
					}
				}
			},
			{
				displayName: "State",
				name: "state",
				type: "options",
				default: "empty",
				options: [
					{
						name: "Empty",
						value: "empty"
					}
				],
				description: "Use `empty` to return only the variables that have no value",
				routing: {
					send: {
						type: "query",
						property: "state"
					}
				}
			}
		]
	},
	{
		displayName: "Variable ID",
		name: "variableId",
		type: "string",
		default: "",
		description: "The ID of the variable",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"variable"
				],
				operation: [
					"updateVariable"
				]
			}
		}
	},
	{
		displayName: "Key",
		name: "key",
		type: "string",
		default: "",
		routing: {
			send: {
				type: "body",
				property: "key"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"variable"
				],
				operation: [
					"updateVariable"
				]
			}
		}
	},
	{
		displayName: "Value",
		name: "value",
		type: "string",
		default: "",
		routing: {
			send: {
				type: "body",
				property: "value"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"variable"
				],
				operation: [
					"updateVariable"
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
					"variable"
				],
				operation: [
					"updateVariable"
				]
			}
		},
		options: [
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
			}
		]
	}
];
