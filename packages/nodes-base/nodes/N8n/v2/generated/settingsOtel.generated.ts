/* eslint-disable n8n-nodes-base/node-param-description-miscased-id */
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
					"settingsOtel"
				]
			}
		},
		options: [
			{
				name: "Retrieve the OpenTelemetry Configuration",
				value: "getOtelSettings",
				action: "Retrieve the OpenTelemetry configuration",
				routing: {
					request: {
						method: "GET",
						url: "/settings/otel"
					}
				}
			},
			{
				name: "Set the OpenTelemetry Configuration",
				value: "updateOtelSettings",
				action: "Set the OpenTelemetry configuration",
				routing: {
					request: {
						method: "PUT",
						url: "/settings/otel"
					}
				}
			},
			{
				name: "Test the Connection to an OTLP Collector",
				value: "testOtelTrace",
				action: "Test the connection to an OTLP collector",
				routing: {
					request: {
						method: "POST",
						url: "/settings/otel/test-trace"
					}
				}
			}
		],
		default: "getOtelSettings"
	},
	{
		displayName: "Exporter Endpoint",
		name: "exporterEndpoint",
		type: "string",
		default: "",
		description: "The base URL of the OTLP collector to export traces to. The value must be an `http://` or `https://` URL, because the scheme selects TLS — for gRPC, `https://` uses SSL and `http://` is plaintext.",
		routing: {
			send: {
				type: "body",
				property: "exporterEndpoint"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsOtel"
				],
				operation: [
					"testOtelTrace"
				]
			}
		}
	},
	{
		displayName: "Exporter Tracing Path",
		name: "exporterTracingPath",
		type: "string",
		default: "",
		description: "The path appended to the endpoint for the OTLP traces signal. Ignored when `exporterProtocol` is `grpc`, which takes no URL path.",
		routing: {
			send: {
				type: "body",
				property: "exporterTracingPath"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsOtel"
				],
				operation: [
					"testOtelTrace"
				]
			}
		}
	},
	{
		displayName: "Exporter Service Name",
		name: "exporterServiceName",
		type: "string",
		default: "",
		description: "The `service.name` resource attribute reported on the test span",
		routing: {
			send: {
				type: "body",
				property: "exporterServiceName"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsOtel"
				],
				operation: [
					"testOtelTrace"
				]
			}
		}
	},
	{
		displayName: "Exporter Headers",
		name: "exporterHeaders",
		type: "string",
		default: "",
		description: "Additional headers sent to the OTLP collector, as a single string of comma-separated `key=value` pairs (e.g. `authorization=Bearer my-token,x-tenant-id=acme`). Whitespace around each key and value is trimmed; a value may contain spaces but not commas. Use an empty string when unused.",
		routing: {
			send: {
				type: "body",
				property: "exporterHeaders"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsOtel"
				],
				operation: [
					"testOtelTrace"
				]
			}
		}
	},
	{
		displayName: "Startup Connectivity Timeout Ms",
		name: "startupConnectivityTimeoutMs",
		type: "number",
		default: 0,
		typeOptions: {
			minValue: 0
		},
		description: "How long, in milliseconds, to wait for the collector to respond",
		routing: {
			send: {
				type: "body",
				property: "startupConnectivityTimeoutMs"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsOtel"
				],
				operation: [
					"testOtelTrace"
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
					"settingsOtel"
				],
				operation: [
					"testOtelTrace"
				]
			}
		},
		options: [
			{
				displayName: "Exporter Protocol",
				name: "exporterProtocol",
				type: "options",
				default: "http/protobuf",
				options: [
					{
						name: "Grpc",
						value: "grpc"
					},
					{
						name: "Http Protobuf",
						value: "http/protobuf"
					}
				],
				description: "The wire protocol used to send the test span. Collectors conventionally serve OTLP/HTTP on port 4318 and OTLP/gRPC on port 4317. The endpoint scheme (`http://` or `https://`) controls TLS for both protocols. Optional: omitting it selects `http/protobuf`, unless an environment variable manages this field, which then supplies the value.",
				routing: {
					send: {
						type: "body",
						property: "exporterProtocol"
					}
				}
			}
		]
	},
	{
		displayName: "Enabled",
		name: "enabled",
		type: "boolean",
		default: false,
		description: "Whether OpenTelemetry tracing is enabled",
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
					"settingsOtel"
				],
				operation: [
					"updateOtelSettings"
				]
			}
		}
	},
	{
		displayName: "Exporter Endpoint",
		name: "exporterEndpoint",
		type: "string",
		default: "",
		description: "The base URL of the OTLP collector to export traces to. The value must be an `http://` or `https://` URL, because the scheme selects TLS — for gRPC, `https://` uses SSL and `http://` is plaintext.",
		routing: {
			send: {
				type: "body",
				property: "exporterEndpoint"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsOtel"
				],
				operation: [
					"updateOtelSettings"
				]
			}
		}
	},
	{
		displayName: "Exporter Tracing Path",
		name: "exporterTracingPath",
		type: "string",
		default: "",
		description: "The path appended to the endpoint for the OTLP traces signal. Ignored when `exporterProtocol` is `grpc`, which takes no URL path.",
		routing: {
			send: {
				type: "body",
				property: "exporterTracingPath"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsOtel"
				],
				operation: [
					"updateOtelSettings"
				]
			}
		}
	},
	{
		displayName: "Exporter Service Name",
		name: "exporterServiceName",
		type: "string",
		default: "",
		description: "The `service.name` resource attribute reported on every span",
		routing: {
			send: {
				type: "body",
				property: "exporterServiceName"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsOtel"
				],
				operation: [
					"updateOtelSettings"
				]
			}
		}
	},
	{
		displayName: "Exporter Headers",
		name: "exporterHeaders",
		type: "string",
		default: "",
		description: "Additional headers sent to the OTLP collector, as a single string of comma-separated `key=value` pairs (e.g. `authorization=Bearer my-token,x-tenant-id=acme`). Whitespace around each key and value is trimmed; a value may contain spaces but not commas. Use an empty string when unused.",
		routing: {
			send: {
				type: "body",
				property: "exporterHeaders"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsOtel"
				],
				operation: [
					"updateOtelSettings"
				]
			}
		}
	},
	{
		displayName: "Traces Sample Rate",
		name: "tracesSampleRate",
		type: "number",
		default: 0,
		typeOptions: {
			minValue: 0,
			maxValue: 1
		},
		description: "The ratio of traces to sample, between 0 (none) and 1 (all)",
		routing: {
			send: {
				type: "body",
				property: "tracesSampleRate"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsOtel"
				],
				operation: [
					"updateOtelSettings"
				]
			}
		}
	},
	{
		displayName: "Startup Connectivity Timeout Ms",
		name: "startupConnectivityTimeoutMs",
		type: "number",
		default: 0,
		typeOptions: {
			minValue: 0
		},
		description: "How long, in milliseconds, to wait when checking the collector is reachable. Also used as the timeout for the test-trace endpoint.",
		routing: {
			send: {
				type: "body",
				property: "startupConnectivityTimeoutMs"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsOtel"
				],
				operation: [
					"updateOtelSettings"
				]
			}
		}
	},
	{
		displayName: "Include Node Spans",
		name: "includeNodeSpans",
		type: "boolean",
		default: false,
		description: "Whether to emit a span for each node execution in addition to the workflow span",
		routing: {
			send: {
				type: "body",
				property: "includeNodeSpans"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsOtel"
				],
				operation: [
					"updateOtelSettings"
				]
			}
		}
	},
	{
		displayName: "Inject Outbound",
		name: "injectOutbound",
		type: "boolean",
		default: false,
		description: "Whether to inject trace context headers into outbound HTTP requests made by nodes",
		routing: {
			send: {
				type: "body",
				property: "injectOutbound"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsOtel"
				],
				operation: [
					"updateOtelSettings"
				]
			}
		}
	},
	{
		displayName: "Production Executions Only",
		name: "productionExecutionsOnly",
		type: "boolean",
		default: false,
		description: "Whether to trace only production executions of published (active) workflows, not manual/test runs",
		routing: {
			send: {
				type: "body",
				property: "productionExecutionsOnly"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"settingsOtel"
				],
				operation: [
					"updateOtelSettings"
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
					"settingsOtel"
				],
				operation: [
					"updateOtelSettings"
				]
			}
		},
		options: [
			{
				displayName: "Emit Node Start Span",
				name: "emitNodeStartSpan",
				type: "boolean",
				default: false,
				description: "Whether to emit a `node.execute.started` span with a duration of 0 ms when each node span starts. This doubles the number of node spans. Has no effect when `includeNodeSpans` is false. Optional: a write that omits it selects `false`, but an instance that sets this field to `true` with an environment variable rejects that write with 409.",
				routing: {
					send: {
						type: "body",
						property: "emitNodeStartSpan"
					}
				}
			},
			{
				displayName: "Emit Workflow Start Span",
				name: "emitWorkflowStartSpan",
				type: "boolean",
				default: false,
				description: "Whether to emit a `workflow.execute.started` span with a duration of 0 ms when each execution or resumed segment starts. Optional: a write that omits it selects `false`, but an instance that sets this field to `true` with an environment variable rejects that write with 409.",
				routing: {
					send: {
						type: "body",
						property: "emitWorkflowStartSpan"
					}
				}
			},
			{
				displayName: "Exporter Protocol",
				name: "exporterProtocol",
				type: "options",
				default: "http/protobuf",
				options: [
					{
						name: "Grpc",
						value: "grpc"
					},
					{
						name: "Http Protobuf",
						value: "http/protobuf"
					}
				],
				description: "The wire protocol used to export spans. Collectors conventionally serve OTLP/HTTP on port 4318 and OTLP/gRPC on port 4317. The endpoint scheme (`http://` or `https://`) controls TLS for both protocols. Optional: a write that omits it selects `http/protobuf`, but an instance that sets this field to another value with an environment variable rejects that write with 409.",
				routing: {
					send: {
						type: "body",
						property: "exporterProtocol"
					}
				}
			}
		]
	}
];
