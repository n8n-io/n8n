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
					"settingsRateLimit"
				]
			}
		},
		options: [
			{
				name: "Retrieve the Public API Rate-Limit Settings",
				value: "getRateLimitSettings",
				action: "Retrieve the Public API rate-limit settings",
				routing: {
					request: {
						method: "GET",
						url: "/settings/rate-limits"
					}
				}
			},
			{
				name: "Set the Public API Rate-Limit Settings",
				value: "updateRateLimitSettings",
				action: "Set the Public API rate-limit settings",
				routing: {
					request: {
						method: "PUT",
						url: "/settings/rate-limits"
					}
				}
			}
		],
		default: "getRateLimitSettings"
	},
	{
		displayName: "Enabled",
		name: "enabled",
		type: "boolean",
		default: false,
		description: "Whether Public API rate limiting is enabled",
		routing: {
			send: {
				type: "body",
				property: "enabled"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsRateLimit"
				],
				operation: [
					"updateRateLimitSettings"
				]
			}
		}
	},
	{
		displayName: "Global Read Limit",
		name: "globalReadLimit",
		type: "number",
		default: 1200,
		typeOptions: {
			minValue: 0
		},
		description: "Read requests allowed for one API key across all endpoints. Set 0 for no limit.",
		routing: {
			send: {
				type: "body",
				property: "globalReadLimit"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsRateLimit"
				],
				operation: [
					"updateRateLimitSettings"
				]
			}
		}
	},
	{
		displayName: "Global Read Window Seconds",
		name: "globalReadWindowSeconds",
		type: "number",
		default: 60,
		typeOptions: {
			minValue: 1
		},
		description: "The window for the global read limit, in seconds",
		routing: {
			send: {
				type: "body",
				property: "globalReadWindowSeconds"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsRateLimit"
				],
				operation: [
					"updateRateLimitSettings"
				]
			}
		}
	},
	{
		displayName: "Global Write Limit",
		name: "globalWriteLimit",
		type: "number",
		default: 600,
		typeOptions: {
			minValue: 0
		},
		description: "Write requests allowed for one API key across all endpoints. Set 0 for no limit.",
		routing: {
			send: {
				type: "body",
				property: "globalWriteLimit"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsRateLimit"
				],
				operation: [
					"updateRateLimitSettings"
				]
			}
		}
	},
	{
		displayName: "Global Write Window Seconds",
		name: "globalWriteWindowSeconds",
		type: "number",
		default: 60,
		typeOptions: {
			minValue: 1
		},
		description: "The window for the global write limit, in seconds",
		routing: {
			send: {
				type: "body",
				property: "globalWriteWindowSeconds"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsRateLimit"
				],
				operation: [
					"updateRateLimitSettings"
				]
			}
		}
	},
	{
		displayName: "Endpoint Read Limit",
		name: "endpointReadLimit",
		type: "number",
		default: 1000,
		typeOptions: {
			minValue: 0
		},
		description: "Read requests allowed for one API key on one endpoint. Set 0 for no limit.",
		routing: {
			send: {
				type: "body",
				property: "endpointReadLimit"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsRateLimit"
				],
				operation: [
					"updateRateLimitSettings"
				]
			}
		}
	},
	{
		displayName: "Endpoint Read Window Seconds",
		name: "endpointReadWindowSeconds",
		type: "number",
		default: 60,
		typeOptions: {
			minValue: 1
		},
		description: "The window for the endpoint read limit, in seconds",
		routing: {
			send: {
				type: "body",
				property: "endpointReadWindowSeconds"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsRateLimit"
				],
				operation: [
					"updateRateLimitSettings"
				]
			}
		}
	},
	{
		displayName: "Endpoint Write Limit",
		name: "endpointWriteLimit",
		type: "number",
		default: 500,
		typeOptions: {
			minValue: 0
		},
		description: "Write requests allowed for one API key on one endpoint. Set 0 for no limit.",
		routing: {
			send: {
				type: "body",
				property: "endpointWriteLimit"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsRateLimit"
				],
				operation: [
					"updateRateLimitSettings"
				]
			}
		}
	},
	{
		displayName: "Endpoint Write Window Seconds",
		name: "endpointWriteWindowSeconds",
		type: "number",
		default: 60,
		typeOptions: {
			minValue: 1
		},
		description: "The window for the endpoint write limit, in seconds",
		routing: {
			send: {
				type: "body",
				property: "endpointWriteWindowSeconds"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsRateLimit"
				],
				operation: [
					"updateRateLimitSettings"
				]
			}
		}
	}
];
