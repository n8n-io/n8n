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
					"skill"
				]
			}
		},
		options: [
			{
				name: "Create a Skill",
				value: "createSkill",
				action: "Create a skill",
				routing: {
					request: {
						method: "POST",
						url: "/skills"
					}
				}
			},
			{
				name: "Delete a Skill",
				value: "deleteSkill",
				action: "Delete a skill",
				routing: {
					request: {
						method: "DELETE",
						url: "=/skills/{{ toPathSegment($parameter[\"skillId\"]) }}"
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
				name: "List Skills",
				value: "listSkills",
				action: "List skills",
				routing: {
					request: {
						method: "GET",
						url: "/skills"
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
				name: "Retrieve a Skill",
				value: "getSkill",
				action: "Retrieve a skill",
				routing: {
					request: {
						method: "GET",
						url: "=/skills/{{ toPathSegment($parameter[\"skillId\"]) }}"
					}
				}
			},
			{
				name: "Update a Skill",
				value: "updateSkill",
				action: "Update a skill",
				routing: {
					request: {
						method: "PUT",
						url: "=/skills/{{ toPathSegment($parameter[\"skillId\"]) }}"
					}
				}
			}
		],
		default: "listSkills"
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
					"skill"
				],
				operation: [
					"createSkill"
				]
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
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"skill"
				],
				operation: [
					"createSkill"
				]
			}
		}
	},
	{
		displayName: "Instructions",
		name: "instructions",
		type: "string",
		default: "",
		typeOptions: {
			rows: 4
		},
		routing: {
			send: {
				type: "body",
				property: "instructions"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"skill"
				],
				operation: [
					"createSkill"
				]
			}
		}
	},
	{
		displayName: "Scope",
		name: "scope",
		type: "options",
		default: "instance",
		options: [
			{
				name: "Instance",
				value: "instance"
			},
			{
				name: "Project",
				value: "project"
			}
		],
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
					"skill"
				],
				operation: [
					"createSkill"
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
					"skill"
				],
				operation: [
					"createSkill"
				]
			}
		},
		options: [
			{
				displayName: "Available To Assistant",
				name: "availableToAssistant",
				type: "boolean",
				default: false,
				routing: {
					send: {
						type: "body",
						property: "availableToAssistant"
					}
				}
			},
			{
				displayName: "Available To MCP",
				name: "availableToMCP",
				type: "boolean",
				default: false,
				routing: {
					send: {
						type: "body",
						property: "availableToMCP"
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
						property: "projectId",
						value: "={{ $value || null }}"
					}
				}
			},
			{
				displayName: "References",
				name: "references",
				type: "json",
				default: "[]",
				hint: "For example [{\"path\": \"notes.md\", \"content\": \"...\"}]",
				routing: {
					send: {
						type: "body",
						property: "references",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			}
		]
	},
	{
		displayName: "Skill ID",
		name: "skillId",
		type: "string",
		default: "",
		description: "The ID of the skill",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"skill"
				],
				operation: [
					"deleteSkill"
				]
			}
		}
	},
	{
		displayName: "Skill ID",
		name: "skillId",
		type: "string",
		default: "",
		description: "The ID of the skill",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"skill"
				],
				operation: [
					"getSkill"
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
					"skill"
				],
				operation: [
					"listSkills"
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
					"skill"
				],
				operation: [
					"listSkills"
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
					"skill"
				],
				operation: [
					"listSkills"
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
						type: "query",
						property: "projectId"
					}
				}
			}
		]
	},
	{
		displayName: "Skill ID",
		name: "skillId",
		type: "string",
		default: "",
		description: "The ID of the skill",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"skill"
				],
				operation: [
					"updateSkill"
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
					"skill"
				],
				operation: [
					"updateSkill"
				]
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
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"skill"
				],
				operation: [
					"updateSkill"
				]
			}
		}
	},
	{
		displayName: "Instructions",
		name: "instructions",
		type: "string",
		default: "",
		typeOptions: {
			rows: 4
		},
		routing: {
			send: {
				type: "body",
				property: "instructions"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"skill"
				],
				operation: [
					"updateSkill"
				]
			}
		}
	},
	{
		displayName: "References",
		name: "references",
		type: "json",
		default: "[]",
		hint: "For example [{\"path\": \"notes.md\", \"content\": \"...\"}]",
		routing: {
			send: {
				type: "body",
				property: "references",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"skill"
				],
				operation: [
					"updateSkill"
				]
			}
		}
	},
	{
		displayName: "Scope",
		name: "scope",
		type: "options",
		default: "instance",
		options: [
			{
				name: "Instance",
				value: "instance"
			},
			{
				name: "Project",
				value: "project"
			}
		],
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
					"skill"
				],
				operation: [
					"updateSkill"
				]
			}
		}
	},
	{
		displayName: "Project ID",
		name: "projectId",
		type: "string",
		default: "",
		hint: "Leave empty for an instance skill",
		routing: {
			send: {
				type: "body",
				property: "projectId",
				value: "={{ $value || null }}"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"skill"
				],
				operation: [
					"updateSkill"
				]
			}
		}
	},
	{
		displayName: "Available To Assistant",
		name: "availableToAssistant",
		type: "boolean",
		default: false,
		routing: {
			send: {
				type: "body",
				property: "availableToAssistant"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"skill"
				],
				operation: [
					"updateSkill"
				]
			}
		}
	},
	{
		displayName: "Available To MCP",
		name: "availableToMCP",
		type: "boolean",
		default: false,
		routing: {
			send: {
				type: "body",
				property: "availableToMCP"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"skill"
				],
				operation: [
					"updateSkill"
				]
			}
		}
	},
	{
		displayName: "Skill Hash",
		name: "skillHash",
		type: "string",
		default: "",
		hint: "Use the Skill Hash from Retrieve a Skill. If the skill changed since then, the update fails.",
		routing: {
			send: {
				type: "body",
				property: "skillHash"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"skill"
				],
				operation: [
					"updateSkill"
				]
			}
		}
	}
];
