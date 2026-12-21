/* eslint-disable n8n-nodes-base/node-param-description-miscased-json */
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
					"logStreaming"
				]
			}
		},
		options: [
			{
				name: "Create a Log Streaming Destination",
				value: "createLogStreamingDestination",
				action: "Create a log streaming destination",
				routing: {
					request: {
						method: "POST",
						url: "/settings/log-streaming/destinations"
					}
				}
			},
			{
				name: "Delete a Log Streaming Destination",
				value: "deleteLogStreamingDestination",
				action: "Delete a log streaming destination",
				routing: {
					request: {
						method: "DELETE",
						url: "=/settings/log-streaming/destinations/{{ toPathSegment($parameter[\"destinationId\"]) }}"
					}
				}
			},
			{
				name: "List Log Streaming Destinations",
				value: "getLogStreamingDestinations",
				action: "List log streaming destinations",
				routing: {
					request: {
						method: "GET",
						url: "/settings/log-streaming/destinations"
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
				name: "List Streamable Event Types",
				value: "getLogStreamingEventTypes",
				action: "List streamable event types",
				routing: {
					request: {
						method: "GET",
						url: "/settings/log-streaming/event-types"
					}
				}
			},
			{
				name: "Retrieve a Log Streaming Destination",
				value: "getLogStreamingDestination",
				action: "Retrieve a log streaming destination",
				routing: {
					request: {
						method: "GET",
						url: "=/settings/log-streaming/destinations/{{ toPathSegment($parameter[\"destinationId\"]) }}"
					}
				}
			},
			{
				name: "Send a Test Message to a Log Streaming Destination",
				value: "testLogStreamingDestination",
				action: "Send a test message to a log streaming destination",
				routing: {
					request: {
						method: "POST",
						url: "=/settings/log-streaming/destinations/{{ toPathSegment($parameter[\"destinationId\"]) }}/test"
					}
				}
			},
			{
				name: "Update a Log Streaming Destination",
				value: "updateLogStreamingDestination",
				action: "Update a log streaming destination",
				routing: {
					request: {
						method: "PUT",
						url: "=/settings/log-streaming/destinations/{{ toPathSegment($parameter[\"destinationId\"]) }}"
					}
				}
			}
		],
		default: "getLogStreamingDestinations"
	},
	{
		displayName: "Type",
		name: "type",
		type: "options",
		default: "webhook",
		options: [
			{
				name: "Sentry",
				value: "sentry"
			},
			{
				name: "Syslog",
				value: "syslog"
			},
			{
				name: "Webhook",
				value: "webhook"
			}
		],
		description: "Sends each event as an HTTP request to a URL",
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
					"logStreaming"
				],
				operation: [
					"createLogStreamingDestination"
				]
			}
		}
	},
	{
		displayName: "Url",
		name: "url",
		type: "string",
		default: "",
		description: "Target URL that receives the event payload",
		routing: {
			send: {
				type: "body",
				property: "url"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"logStreaming"
				],
				operation: [
					"createLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		}
	},
	{
		displayName: "Send Headers",
		name: "sendHeaders",
		type: "boolean",
		default: false,
		description: "Whether to attach custom headers to the request",
		routing: {
			send: {
				type: "body",
				property: "sendHeaders"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"logStreaming"
				],
				operation: [
					"createLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		}
	},
	{
		displayName: "Specify Headers",
		name: "specifyHeaders",
		type: "options",
		default: "keypair",
		options: [
			{
				name: "Json",
				value: "json"
			},
			{
				name: "Keypair",
				value: "keypair"
			}
		],
		description: "How custom headers are provided — `keypair` or `json`",
		routing: {
			send: {
				type: "body",
				property: "specifyHeaders"
			}
		},
		displayOptions: {
			show: {
				sendHeaders: [
					true
				],
				resource: [
					"logStreaming"
				],
				operation: [
					"createLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		}
	},
	{
		displayName: "Header Parameters",
		name: "headerParameters",
		type: "fixedCollection",
		default: {
			parameters: []
		},
		description: "Key-value pairs used when the matching `specify*` field is `keypair`",
		typeOptions: {
			multipleValues: true
		},
		placeholder: "Add Header",
		options: [
			{
				name: "parameters",
				displayName: "Header",
				values: [
					{
						displayName: "Name",
						name: "name",
						type: "string",
						default: ""
					},
					{
						displayName: "Value",
						name: "value",
						type: "string",
						default: ""
					}
				]
			}
		],
		routing: {
			send: {
				type: "body",
				property: "headerParameters",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		displayOptions: {
			show: {
				sendHeaders: [
					true
				],
				specifyHeaders: [
					"keypair"
				],
				resource: [
					"logStreaming"
				],
				operation: [
					"createLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		}
	},
	{
		displayName: "JSON Headers",
		name: "jsonHeaders",
		type: "json",
		default: "{}",
		description: "Custom headers as a JSON string when `specifyHeaders` is `json`",
		hint: "For example {\"Authorization\": \"Bearer YOUR_TOKEN\"}",
		routing: {
			send: {
				type: "body",
				property: "jsonHeaders"
			}
		},
		displayOptions: {
			show: {
				sendHeaders: [
					true
				],
				specifyHeaders: [
					"json"
				],
				resource: [
					"logStreaming"
				],
				operation: [
					"createLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		}
	},
	{
		displayName: "Send Query",
		name: "sendQuery",
		type: "boolean",
		default: false,
		description: "Whether to attach query parameters to the request",
		routing: {
			send: {
				type: "body",
				property: "sendQuery"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"logStreaming"
				],
				operation: [
					"createLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		}
	},
	{
		displayName: "Specify Query",
		name: "specifyQuery",
		type: "options",
		default: "keypair",
		options: [
			{
				name: "Json",
				value: "json"
			},
			{
				name: "Keypair",
				value: "keypair"
			}
		],
		description: "How query parameters are provided — `keypair` or `json`",
		routing: {
			send: {
				type: "body",
				property: "specifyQuery"
			}
		},
		displayOptions: {
			show: {
				sendQuery: [
					true
				],
				resource: [
					"logStreaming"
				],
				operation: [
					"createLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		}
	},
	{
		displayName: "Query Parameters",
		name: "queryParameters",
		type: "fixedCollection",
		default: {
			parameters: []
		},
		description: "Key-value pairs used when the matching `specify*` field is `keypair`",
		typeOptions: {
			multipleValues: true
		},
		placeholder: "Add Query Parameter",
		options: [
			{
				name: "parameters",
				displayName: "Query Parameter",
				values: [
					{
						displayName: "Name",
						name: "name",
						type: "string",
						default: ""
					},
					{
						displayName: "Value",
						name: "value",
						type: "string",
						default: ""
					}
				]
			}
		],
		routing: {
			send: {
				type: "body",
				property: "queryParameters",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		displayOptions: {
			show: {
				sendQuery: [
					true
				],
				specifyQuery: [
					"keypair"
				],
				resource: [
					"logStreaming"
				],
				operation: [
					"createLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		}
	},
	{
		displayName: "JSON Query",
		name: "jsonQuery",
		type: "json",
		default: "{}",
		description: "Query parameters as a JSON string when `specifyQuery` is `json`",
		hint: "For example {\"token\": \"YOUR_TOKEN\"}",
		routing: {
			send: {
				type: "body",
				property: "jsonQuery"
			}
		},
		displayOptions: {
			show: {
				sendQuery: [
					true
				],
				specifyQuery: [
					"json"
				],
				resource: [
					"logStreaming"
				],
				operation: [
					"createLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		}
	},
	{
		displayName: "Host",
		name: "host",
		type: "string",
		default: "",
		description: "Syslog server host",
		routing: {
			send: {
				type: "body",
				property: "host"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"logStreaming"
				],
				operation: [
					"createLogStreamingDestination"
				],
				type: [
					"syslog"
				]
			}
		}
	},
	{
		displayName: "Dsn",
		name: "dsn",
		type: "string",
		default: "",
		description: "Sentry DSN the events are sent to",
		routing: {
			send: {
				type: "body",
				property: "dsn"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"logStreaming"
				],
				operation: [
					"createLogStreamingDestination"
				],
				type: [
					"sentry"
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
					"logStreaming"
				],
				operation: [
					"createLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		},
		options: [
			{
				displayName: "Anonymize Audit Messages",
				name: "anonymizeAuditMessages",
				type: "boolean",
				default: false,
				description: "Whether audit message payloads are anonymized before being sent",
				routing: {
					send: {
						type: "body",
						property: "anonymizeAuditMessages"
					}
				}
			},
			{
				displayName: "Enabled",
				name: "enabled",
				type: "boolean",
				default: false,
				description: "Whether the destination currently receives events",
				routing: {
					send: {
						type: "body",
						property: "enabled"
					}
				}
			},
			{
				displayName: "Failure Window",
				name: "failureWindow",
				type: "number",
				default: 60000,
				typeOptions: {
					minValue: 1
				},
				description: "Sliding window, in milliseconds, over which failures are counted",
				routing: {
					send: {
						type: "body",
						property: "circuitBreaker.failureWindow"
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
				displayName: "Label",
				name: "label",
				type: "string",
				default: "",
				description: "Human-readable name shown in the UI",
				routing: {
					send: {
						type: "body",
						property: "label"
					}
				}
			},
			{
				displayName: "Max Failures",
				name: "maxFailures",
				type: "number",
				default: 5,
				typeOptions: {
					minValue: 1
				},
				description: "Maximum failures within the sliding window before the breaker opens",
				routing: {
					send: {
						type: "body",
						property: "circuitBreaker.maxFailures"
					}
				}
			},
			{
				displayName: "Method",
				name: "method",
				type: "options",
				default: "POST",
				options: [
					{
						name: "GET",
						value: "GET"
					},
					{
						name: "POST",
						value: "POST"
					},
					{
						name: "PUT",
						value: "PUT"
					}
				],
				description: "HTTP method used for the request",
				routing: {
					send: {
						type: "body",
						property: "method"
					}
				}
			},
			{
				displayName: "HTTP Options",
				name: "options",
				type: "json",
				default: "{}",
				description: "Additional HTTP request options",
				hint: "For example {\"timeout\": 5000, \"redirect\": {\"redirect\": {\"followRedirects\": true, \"maxRedirects\": 3}}}",
				routing: {
					send: {
						type: "body",
						property: "options",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			},
			{
				displayName: "Subscribed Events",
				name: "subscribedEvents",
				type: "json",
				default: "[]",
				description: "Event names (or group prefixes, e.g. `n8n.workflow`, which matches all `n8n.workflow.*` events) this destination receives. Use `*` to receive all events. With an empty list, the destination receives no events. Retrieve the full list of streamable event names from `GET /settings/log-streaming/event-types`.",
				hint: "For example [\"*\"] for all events, or [\"n8n.workflow\", \"n8n.audit\"] for these groups",
				routing: {
					send: {
						type: "body",
						property: "subscribedEvents",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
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
					"logStreaming"
				],
				operation: [
					"createLogStreamingDestination"
				],
				type: [
					"syslog"
				]
			}
		},
		options: [
			{
				displayName: "Anonymize Audit Messages",
				name: "anonymizeAuditMessages",
				type: "boolean",
				default: false,
				description: "Whether audit message payloads are anonymized before being sent",
				routing: {
					send: {
						type: "body",
						property: "anonymizeAuditMessages"
					}
				}
			},
			{
				displayName: "App Name",
				name: "app_name",
				type: "string",
				default: "n8n",
				description: "Application name reported in the syslog message",
				routing: {
					send: {
						type: "body",
						property: "app_name"
					}
				}
			},
			{
				displayName: "Enabled",
				name: "enabled",
				type: "boolean",
				default: false,
				description: "Whether the destination currently receives events",
				routing: {
					send: {
						type: "body",
						property: "enabled"
					}
				}
			},
			{
				displayName: "Facility",
				name: "facility",
				type: "number",
				default: 16,
				typeOptions: {
					minValue: 0,
					maxValue: 23
				},
				description: "Syslog facility code (0–23, per RFC 5424). Common values: 0 Kernel, 1 User, 3 System, 13 Audit, 14 Alert, 16 Local0, 17 Local1, 18 Local2, 19 Local3, 20 Local4, 21 Local5, 22 Local6, 23 Local7.",
				routing: {
					send: {
						type: "body",
						property: "facility"
					}
				}
			},
			{
				displayName: "Failure Window",
				name: "failureWindow",
				type: "number",
				default: 60000,
				typeOptions: {
					minValue: 1
				},
				description: "Sliding window, in milliseconds, over which failures are counted",
				routing: {
					send: {
						type: "body",
						property: "circuitBreaker.failureWindow"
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
				displayName: "Label",
				name: "label",
				type: "string",
				default: "",
				description: "Human-readable name shown in the UI",
				routing: {
					send: {
						type: "body",
						property: "label"
					}
				}
			},
			{
				displayName: "Max Failures",
				name: "maxFailures",
				type: "number",
				default: 5,
				typeOptions: {
					minValue: 1
				},
				description: "Maximum failures within the sliding window before the breaker opens",
				routing: {
					send: {
						type: "body",
						property: "circuitBreaker.maxFailures"
					}
				}
			},
			{
				displayName: "Port",
				name: "port",
				type: "number",
				default: 514,
				typeOptions: {
					minValue: 1
				},
				description: "Syslog server port",
				routing: {
					send: {
						type: "body",
						property: "port"
					}
				}
			},
			{
				displayName: "Protocol",
				name: "protocol",
				type: "options",
				default: "udp",
				options: [
					{
						name: "Tcp",
						value: "tcp"
					},
					{
						name: "Tls",
						value: "tls"
					},
					{
						name: "Udp",
						value: "udp"
					}
				],
				description: "Transport protocol",
				routing: {
					send: {
						type: "body",
						property: "protocol"
					}
				}
			},
			{
				displayName: "Subscribed Events",
				name: "subscribedEvents",
				type: "json",
				default: "[]",
				description: "Event names (or group prefixes, e.g. `n8n.workflow`, which matches all `n8n.workflow.*` events) this destination receives. Use `*` to receive all events. With an empty list, the destination receives no events. Retrieve the full list of streamable event names from `GET /settings/log-streaming/event-types`.",
				hint: "For example [\"*\"] for all events, or [\"n8n.workflow\", \"n8n.audit\"] for these groups",
				routing: {
					send: {
						type: "body",
						property: "subscribedEvents",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			},
			{
				displayName: "Tls Ca",
				name: "tlsCa",
				type: "string",
				default: "",
				description: "PEM-encoded CA certificate used when `protocol` is `tls`",
				routing: {
					send: {
						type: "body",
						property: "tlsCa"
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
					"logStreaming"
				],
				operation: [
					"createLogStreamingDestination"
				],
				type: [
					"sentry"
				]
			}
		},
		options: [
			{
				displayName: "Anonymize Audit Messages",
				name: "anonymizeAuditMessages",
				type: "boolean",
				default: false,
				description: "Whether audit message payloads are anonymized before being sent",
				routing: {
					send: {
						type: "body",
						property: "anonymizeAuditMessages"
					}
				}
			},
			{
				displayName: "Enabled",
				name: "enabled",
				type: "boolean",
				default: false,
				description: "Whether the destination currently receives events",
				routing: {
					send: {
						type: "body",
						property: "enabled"
					}
				}
			},
			{
				displayName: "Failure Window",
				name: "failureWindow",
				type: "number",
				default: 60000,
				typeOptions: {
					minValue: 1
				},
				description: "Sliding window, in milliseconds, over which failures are counted",
				routing: {
					send: {
						type: "body",
						property: "circuitBreaker.failureWindow"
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
				displayName: "Label",
				name: "label",
				type: "string",
				default: "",
				description: "Human-readable name shown in the UI",
				routing: {
					send: {
						type: "body",
						property: "label"
					}
				}
			},
			{
				displayName: "Max Failures",
				name: "maxFailures",
				type: "number",
				default: 5,
				typeOptions: {
					minValue: 1
				},
				description: "Maximum failures within the sliding window before the breaker opens",
				routing: {
					send: {
						type: "body",
						property: "circuitBreaker.maxFailures"
					}
				}
			},
			{
				displayName: "Subscribed Events",
				name: "subscribedEvents",
				type: "json",
				default: "[]",
				description: "Event names (or group prefixes, e.g. `n8n.workflow`, which matches all `n8n.workflow.*` events) this destination receives. Use `*` to receive all events. With an empty list, the destination receives no events. Retrieve the full list of streamable event names from `GET /settings/log-streaming/event-types`.",
				hint: "For example [\"*\"] for all events, or [\"n8n.workflow\", \"n8n.audit\"] for these groups",
				routing: {
					send: {
						type: "body",
						property: "subscribedEvents",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			}
		]
	},
	{
		displayName: "Destination ID",
		name: "destinationId",
		type: "string",
		default: "",
		description: "The ID of the log streaming destination",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"logStreaming"
				],
				operation: [
					"deleteLogStreamingDestination"
				]
			}
		}
	},
	{
		displayName: "Destination ID",
		name: "destinationId",
		type: "string",
		default: "",
		description: "The ID of the log streaming destination",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"logStreaming"
				],
				operation: [
					"getLogStreamingDestination"
				]
			}
		}
	},
	{
		displayName: "Destination ID",
		name: "destinationId",
		type: "string",
		default: "",
		description: "The ID of the log streaming destination",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"logStreaming"
				],
				operation: [
					"testLogStreamingDestination"
				]
			}
		}
	},
	{
		displayName: "Destination ID",
		name: "destinationId",
		type: "string",
		default: "",
		description: "The ID of the log streaming destination",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"logStreaming"
				],
				operation: [
					"updateLogStreamingDestination"
				]
			}
		}
	},
	{
		displayName: "Type",
		name: "type",
		type: "options",
		default: "webhook",
		options: [
			{
				name: "Sentry",
				value: "sentry"
			},
			{
				name: "Syslog",
				value: "syslog"
			},
			{
				name: "Webhook",
				value: "webhook"
			}
		],
		description: "Sends each event as an HTTP request to a URL",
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
					"logStreaming"
				],
				operation: [
					"updateLogStreamingDestination"
				]
			}
		}
	},
	{
		displayName: "Url",
		name: "url",
		type: "string",
		default: "",
		description: "Target URL that receives the event payload",
		routing: {
			send: {
				type: "body",
				property: "url"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"logStreaming"
				],
				operation: [
					"updateLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		}
	},
	{
		displayName: "Send Headers",
		name: "sendHeaders",
		type: "boolean",
		default: false,
		description: "Whether to attach custom headers to the request",
		routing: {
			send: {
				type: "body",
				property: "sendHeaders"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"logStreaming"
				],
				operation: [
					"updateLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		}
	},
	{
		displayName: "Specify Headers",
		name: "specifyHeaders",
		type: "options",
		default: "keypair",
		options: [
			{
				name: "Json",
				value: "json"
			},
			{
				name: "Keypair",
				value: "keypair"
			}
		],
		description: "How custom headers are provided — `keypair` or `json`",
		routing: {
			send: {
				type: "body",
				property: "specifyHeaders"
			}
		},
		displayOptions: {
			show: {
				sendHeaders: [
					true
				],
				resource: [
					"logStreaming"
				],
				operation: [
					"updateLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		}
	},
	{
		displayName: "Header Parameters",
		name: "headerParameters",
		type: "fixedCollection",
		default: {
			parameters: []
		},
		description: "Key-value pairs used when the matching `specify*` field is `keypair`",
		typeOptions: {
			multipleValues: true
		},
		placeholder: "Add Header",
		options: [
			{
				name: "parameters",
				displayName: "Header",
				values: [
					{
						displayName: "Name",
						name: "name",
						type: "string",
						default: ""
					},
					{
						displayName: "Value",
						name: "value",
						type: "string",
						default: ""
					}
				]
			}
		],
		routing: {
			send: {
				type: "body",
				property: "headerParameters",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		displayOptions: {
			show: {
				sendHeaders: [
					true
				],
				specifyHeaders: [
					"keypair"
				],
				resource: [
					"logStreaming"
				],
				operation: [
					"updateLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		}
	},
	{
		displayName: "JSON Headers",
		name: "jsonHeaders",
		type: "json",
		default: "{}",
		description: "Custom headers as a JSON string when `specifyHeaders` is `json`",
		hint: "For example {\"Authorization\": \"Bearer YOUR_TOKEN\"}",
		routing: {
			send: {
				type: "body",
				property: "jsonHeaders"
			}
		},
		displayOptions: {
			show: {
				sendHeaders: [
					true
				],
				specifyHeaders: [
					"json"
				],
				resource: [
					"logStreaming"
				],
				operation: [
					"updateLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		}
	},
	{
		displayName: "Send Query",
		name: "sendQuery",
		type: "boolean",
		default: false,
		description: "Whether to attach query parameters to the request",
		routing: {
			send: {
				type: "body",
				property: "sendQuery"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"logStreaming"
				],
				operation: [
					"updateLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		}
	},
	{
		displayName: "Specify Query",
		name: "specifyQuery",
		type: "options",
		default: "keypair",
		options: [
			{
				name: "Json",
				value: "json"
			},
			{
				name: "Keypair",
				value: "keypair"
			}
		],
		description: "How query parameters are provided — `keypair` or `json`",
		routing: {
			send: {
				type: "body",
				property: "specifyQuery"
			}
		},
		displayOptions: {
			show: {
				sendQuery: [
					true
				],
				resource: [
					"logStreaming"
				],
				operation: [
					"updateLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		}
	},
	{
		displayName: "Query Parameters",
		name: "queryParameters",
		type: "fixedCollection",
		default: {
			parameters: []
		},
		description: "Key-value pairs used when the matching `specify*` field is `keypair`",
		typeOptions: {
			multipleValues: true
		},
		placeholder: "Add Query Parameter",
		options: [
			{
				name: "parameters",
				displayName: "Query Parameter",
				values: [
					{
						displayName: "Name",
						name: "name",
						type: "string",
						default: ""
					},
					{
						displayName: "Value",
						name: "value",
						type: "string",
						default: ""
					}
				]
			}
		],
		routing: {
			send: {
				type: "body",
				property: "queryParameters",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		displayOptions: {
			show: {
				sendQuery: [
					true
				],
				specifyQuery: [
					"keypair"
				],
				resource: [
					"logStreaming"
				],
				operation: [
					"updateLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		}
	},
	{
		displayName: "JSON Query",
		name: "jsonQuery",
		type: "json",
		default: "{}",
		description: "Query parameters as a JSON string when `specifyQuery` is `json`",
		hint: "For example {\"token\": \"YOUR_TOKEN\"}",
		routing: {
			send: {
				type: "body",
				property: "jsonQuery"
			}
		},
		displayOptions: {
			show: {
				sendQuery: [
					true
				],
				specifyQuery: [
					"json"
				],
				resource: [
					"logStreaming"
				],
				operation: [
					"updateLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		}
	},
	{
		displayName: "Host",
		name: "host",
		type: "string",
		default: "",
		description: "Syslog server host",
		routing: {
			send: {
				type: "body",
				property: "host"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"logStreaming"
				],
				operation: [
					"updateLogStreamingDestination"
				],
				type: [
					"syslog"
				]
			}
		}
	},
	{
		displayName: "Dsn",
		name: "dsn",
		type: "string",
		default: "",
		description: "Sentry DSN the events are sent to",
		routing: {
			send: {
				type: "body",
				property: "dsn"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"logStreaming"
				],
				operation: [
					"updateLogStreamingDestination"
				],
				type: [
					"sentry"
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
					"logStreaming"
				],
				operation: [
					"updateLogStreamingDestination"
				],
				type: [
					"webhook"
				]
			}
		},
		options: [
			{
				displayName: "Anonymize Audit Messages",
				name: "anonymizeAuditMessages",
				type: "boolean",
				default: false,
				description: "Whether audit message payloads are anonymized before being sent",
				routing: {
					send: {
						type: "body",
						property: "anonymizeAuditMessages"
					}
				}
			},
			{
				displayName: "Enabled",
				name: "enabled",
				type: "boolean",
				default: false,
				description: "Whether the destination currently receives events",
				routing: {
					send: {
						type: "body",
						property: "enabled"
					}
				}
			},
			{
				displayName: "Failure Window",
				name: "failureWindow",
				type: "number",
				default: 60000,
				typeOptions: {
					minValue: 1
				},
				description: "Sliding window, in milliseconds, over which failures are counted",
				routing: {
					send: {
						type: "body",
						property: "circuitBreaker.failureWindow"
					}
				}
			},
			{
				displayName: "Label",
				name: "label",
				type: "string",
				default: "",
				description: "Human-readable name shown in the UI",
				routing: {
					send: {
						type: "body",
						property: "label"
					}
				}
			},
			{
				displayName: "Max Failures",
				name: "maxFailures",
				type: "number",
				default: 5,
				typeOptions: {
					minValue: 1
				},
				description: "Maximum failures within the sliding window before the breaker opens",
				routing: {
					send: {
						type: "body",
						property: "circuitBreaker.maxFailures"
					}
				}
			},
			{
				displayName: "Method",
				name: "method",
				type: "options",
				default: "POST",
				options: [
					{
						name: "GET",
						value: "GET"
					},
					{
						name: "POST",
						value: "POST"
					},
					{
						name: "PUT",
						value: "PUT"
					}
				],
				description: "HTTP method used for the request",
				routing: {
					send: {
						type: "body",
						property: "method"
					}
				}
			},
			{
				displayName: "HTTP Options",
				name: "options",
				type: "json",
				default: "{}",
				description: "Additional HTTP request options",
				hint: "For example {\"timeout\": 5000, \"redirect\": {\"redirect\": {\"followRedirects\": true, \"maxRedirects\": 3}}}",
				routing: {
					send: {
						type: "body",
						property: "options",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			},
			{
				displayName: "Subscribed Events",
				name: "subscribedEvents",
				type: "json",
				default: "[]",
				description: "Event names (or group prefixes, e.g. `n8n.workflow`, which matches all `n8n.workflow.*` events) this destination receives. Use `*` to receive all events. With an empty list, the destination receives no events. Retrieve the full list of streamable event names from `GET /settings/log-streaming/event-types`.",
				hint: "For example [\"*\"] for all events, or [\"n8n.workflow\", \"n8n.audit\"] for these groups",
				routing: {
					send: {
						type: "body",
						property: "subscribedEvents",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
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
					"logStreaming"
				],
				operation: [
					"updateLogStreamingDestination"
				],
				type: [
					"syslog"
				]
			}
		},
		options: [
			{
				displayName: "Anonymize Audit Messages",
				name: "anonymizeAuditMessages",
				type: "boolean",
				default: false,
				description: "Whether audit message payloads are anonymized before being sent",
				routing: {
					send: {
						type: "body",
						property: "anonymizeAuditMessages"
					}
				}
			},
			{
				displayName: "App Name",
				name: "app_name",
				type: "string",
				default: "n8n",
				description: "Application name reported in the syslog message",
				routing: {
					send: {
						type: "body",
						property: "app_name"
					}
				}
			},
			{
				displayName: "Enabled",
				name: "enabled",
				type: "boolean",
				default: false,
				description: "Whether the destination currently receives events",
				routing: {
					send: {
						type: "body",
						property: "enabled"
					}
				}
			},
			{
				displayName: "Facility",
				name: "facility",
				type: "number",
				default: 16,
				typeOptions: {
					minValue: 0,
					maxValue: 23
				},
				description: "Syslog facility code (0–23, per RFC 5424). Common values: 0 Kernel, 1 User, 3 System, 13 Audit, 14 Alert, 16 Local0, 17 Local1, 18 Local2, 19 Local3, 20 Local4, 21 Local5, 22 Local6, 23 Local7.",
				routing: {
					send: {
						type: "body",
						property: "facility"
					}
				}
			},
			{
				displayName: "Failure Window",
				name: "failureWindow",
				type: "number",
				default: 60000,
				typeOptions: {
					minValue: 1
				},
				description: "Sliding window, in milliseconds, over which failures are counted",
				routing: {
					send: {
						type: "body",
						property: "circuitBreaker.failureWindow"
					}
				}
			},
			{
				displayName: "Label",
				name: "label",
				type: "string",
				default: "",
				description: "Human-readable name shown in the UI",
				routing: {
					send: {
						type: "body",
						property: "label"
					}
				}
			},
			{
				displayName: "Max Failures",
				name: "maxFailures",
				type: "number",
				default: 5,
				typeOptions: {
					minValue: 1
				},
				description: "Maximum failures within the sliding window before the breaker opens",
				routing: {
					send: {
						type: "body",
						property: "circuitBreaker.maxFailures"
					}
				}
			},
			{
				displayName: "Port",
				name: "port",
				type: "number",
				default: 514,
				typeOptions: {
					minValue: 1
				},
				description: "Syslog server port",
				routing: {
					send: {
						type: "body",
						property: "port"
					}
				}
			},
			{
				displayName: "Protocol",
				name: "protocol",
				type: "options",
				default: "udp",
				options: [
					{
						name: "Tcp",
						value: "tcp"
					},
					{
						name: "Tls",
						value: "tls"
					},
					{
						name: "Udp",
						value: "udp"
					}
				],
				description: "Transport protocol",
				routing: {
					send: {
						type: "body",
						property: "protocol"
					}
				}
			},
			{
				displayName: "Subscribed Events",
				name: "subscribedEvents",
				type: "json",
				default: "[]",
				description: "Event names (or group prefixes, e.g. `n8n.workflow`, which matches all `n8n.workflow.*` events) this destination receives. Use `*` to receive all events. With an empty list, the destination receives no events. Retrieve the full list of streamable event names from `GET /settings/log-streaming/event-types`.",
				hint: "For example [\"*\"] for all events, or [\"n8n.workflow\", \"n8n.audit\"] for these groups",
				routing: {
					send: {
						type: "body",
						property: "subscribedEvents",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			},
			{
				displayName: "Tls Ca",
				name: "tlsCa",
				type: "string",
				default: "",
				description: "PEM-encoded CA certificate used when `protocol` is `tls`",
				routing: {
					send: {
						type: "body",
						property: "tlsCa"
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
					"logStreaming"
				],
				operation: [
					"updateLogStreamingDestination"
				],
				type: [
					"sentry"
				]
			}
		},
		options: [
			{
				displayName: "Anonymize Audit Messages",
				name: "anonymizeAuditMessages",
				type: "boolean",
				default: false,
				description: "Whether audit message payloads are anonymized before being sent",
				routing: {
					send: {
						type: "body",
						property: "anonymizeAuditMessages"
					}
				}
			},
			{
				displayName: "Enabled",
				name: "enabled",
				type: "boolean",
				default: false,
				description: "Whether the destination currently receives events",
				routing: {
					send: {
						type: "body",
						property: "enabled"
					}
				}
			},
			{
				displayName: "Failure Window",
				name: "failureWindow",
				type: "number",
				default: 60000,
				typeOptions: {
					minValue: 1
				},
				description: "Sliding window, in milliseconds, over which failures are counted",
				routing: {
					send: {
						type: "body",
						property: "circuitBreaker.failureWindow"
					}
				}
			},
			{
				displayName: "Label",
				name: "label",
				type: "string",
				default: "",
				description: "Human-readable name shown in the UI",
				routing: {
					send: {
						type: "body",
						property: "label"
					}
				}
			},
			{
				displayName: "Max Failures",
				name: "maxFailures",
				type: "number",
				default: 5,
				typeOptions: {
					minValue: 1
				},
				description: "Maximum failures within the sliding window before the breaker opens",
				routing: {
					send: {
						type: "body",
						property: "circuitBreaker.maxFailures"
					}
				}
			},
			{
				displayName: "Subscribed Events",
				name: "subscribedEvents",
				type: "json",
				default: "[]",
				description: "Event names (or group prefixes, e.g. `n8n.workflow`, which matches all `n8n.workflow.*` events) this destination receives. Use `*` to receive all events. With an empty list, the destination receives no events. Retrieve the full list of streamable event names from `GET /settings/log-streaming/event-types`.",
				hint: "For example [\"*\"] for all events, or [\"n8n.workflow\", \"n8n.audit\"] for these groups",
				routing: {
					send: {
						type: "body",
						property: "subscribedEvents",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			}
		]
	}
];
