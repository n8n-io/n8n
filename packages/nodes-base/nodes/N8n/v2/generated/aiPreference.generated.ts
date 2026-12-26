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
					"aiPreference"
				]
			}
		},
		options: [
			{
				name: "Create an AI Preference",
				value: "createAiPreference",
				action: "Create an AI preference",
				routing: {
					request: {
						method: "POST",
						url: "/ai-preferences"
					}
				}
			},
			{
				name: "Delete an AI Preference",
				value: "deleteAiPreference",
				action: "Delete an AI preference",
				routing: {
					request: {
						method: "DELETE",
						url: "=/ai-preferences/{{ toPathSegment($parameter[\"aiPreferenceId\"]) }}"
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
				name: "List AI Preferences",
				value: "listAiPreferences",
				action: "List AI preferences",
				routing: {
					request: {
						method: "GET",
						url: "/ai-preferences"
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
				name: "Retrieve an AI Preference",
				value: "getAiPreference",
				action: "Retrieve an AI preference",
				routing: {
					request: {
						method: "GET",
						url: "=/ai-preferences/{{ toPathSegment($parameter[\"aiPreferenceId\"]) }}"
					}
				}
			},
			{
				name: "Update an AI Preference",
				value: "updateAiPreference",
				action: "Update an AI preference",
				routing: {
					request: {
						method: "PUT",
						url: "=/ai-preferences/{{ toPathSegment($parameter[\"aiPreferenceId\"]) }}"
					}
				}
			}
		],
		default: "listAiPreferences"
	},
	{
		displayName: "Scope",
		name: "scope",
		type: "options",
		default: "user",
		options: [
			{
				name: "Instance",
				value: "instance"
			},
			{
				name: "Project",
				value: "project"
			},
			{
				name: "User",
				value: "user"
			}
		],
		description: "Where the preference applies: `user` for one user, `project` for one project, or `instance` for all users",
		noDataExpression: true,
		routing: {
			send: {
				type: "body",
				property: "scope"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"aiPreference"
				],
				operation: [
					"createAiPreference"
				]
			}
		}
	},
	{
		displayName: "Content",
		name: "content",
		type: "string",
		default: "",
		description: "One instruction, written as the user would say it. At most 2000 characters. A scope that already holds 50 preferences refuses a new one, so edit or delete one first.",
		routing: {
			send: {
				type: "body",
				property: "content"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"aiPreference"
				],
				operation: [
					"createAiPreference"
				]
			}
		}
	},
	{
		displayName: "Project ID",
		name: "projectId",
		type: "string",
		default: "",
		description: "The ID of the project that owns the preference",
		routing: {
			send: {
				type: "body",
				property: "projectId"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"aiPreference"
				],
				operation: [
					"createAiPreference"
				],
				scope: [
					"project"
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
					"aiPreference"
				],
				operation: [
					"createAiPreference"
				],
				scope: [
					"user"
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
				displayName: "User ID",
				name: "userId",
				type: "string",
				default: "",
				description: "The ID of the user that owns the preference. Leave empty to create the preference for yourself.",
				routing: {
					send: {
						type: "body",
						property: "userId"
					}
				}
			}
		]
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
					"aiPreference"
				],
				operation: [
					"createAiPreference"
				],
				scope: [
					"project",
					"instance"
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
		displayName: "AI Preference ID",
		name: "aiPreferenceId",
		type: "string",
		default: "",
		description: "The ID of the AI preference",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"aiPreference"
				],
				operation: [
					"deleteAiPreference"
				]
			}
		}
	},
	{
		displayName: "AI Preference ID",
		name: "aiPreferenceId",
		type: "string",
		default: "",
		description: "The ID of the AI preference",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"aiPreference"
				],
				operation: [
					"getAiPreference"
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
								scope: "={{ $request.qs?.[\"scope\"] }}",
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
					"aiPreference"
				],
				operation: [
					"listAiPreferences"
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
					"aiPreference"
				],
				operation: [
					"listAiPreferences"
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
					"aiPreference"
				],
				operation: [
					"listAiPreferences"
				]
			}
		},
		options: [
			{
				displayName: "Project ID",
				name: "projectId",
				type: "string",
				default: "",
				description: "Return only the preferences of this project. Use it with no scope or with the `project` scope.",
				routing: {
					send: {
						type: "query",
						property: "projectId"
					}
				}
			},
			{
				displayName: "Scope",
				name: "scope",
				type: "options",
				default: "project",
				options: [
					{
						name: "Instance",
						value: "instance"
					},
					{
						name: "Project",
						value: "project"
					},
					{
						name: "User",
						value: "user"
					}
				],
				description: "Return only the preferences of this scope",
				routing: {
					send: {
						type: "query",
						property: "scope"
					}
				}
			}
		]
	},
	{
		displayName: "AI Preference ID",
		name: "aiPreferenceId",
		type: "string",
		default: "",
		description: "The ID of the AI preference",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"aiPreference"
				],
				operation: [
					"updateAiPreference"
				]
			}
		}
	},
	{
		displayName: "Scope",
		name: "scope",
		type: "options",
		default: "user",
		options: [
			{
				name: "Instance",
				value: "instance"
			},
			{
				name: "Project",
				value: "project"
			},
			{
				name: "User",
				value: "user"
			}
		],
		description: "Where the preference applies: `user` for one user, `project` for one project, or `instance` for all users",
		noDataExpression: true,
		routing: {
			send: {
				type: "body",
				property: "scope"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"aiPreference"
				],
				operation: [
					"updateAiPreference"
				]
			}
		}
	},
	{
		displayName: "Content",
		name: "content",
		type: "string",
		default: "",
		description: "One instruction, written as the user would say it. At most 2000 characters. A scope that already holds 50 preferences refuses a new one, so edit or delete one first.",
		routing: {
			send: {
				type: "body",
				property: "content"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"aiPreference"
				],
				operation: [
					"updateAiPreference"
				]
			}
		}
	},
	{
		displayName: "User ID",
		name: "userId",
		type: "string",
		default: "",
		description: "The ID of the user that owns the preference",
		routing: {
			send: {
				type: "body",
				property: "userId"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"aiPreference"
				],
				operation: [
					"updateAiPreference"
				],
				scope: [
					"user"
				]
			}
		}
	},
	{
		displayName: "Project ID",
		name: "projectId",
		type: "string",
		default: "",
		description: "The ID of the project that owns the preference",
		routing: {
			send: {
				type: "body",
				property: "projectId"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"aiPreference"
				],
				operation: [
					"updateAiPreference"
				],
				scope: [
					"project"
				]
			}
		}
	}
];
