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
					"discover"
				]
			}
		},
		options: [
			{
				name: "Discover Available API Capabilities",
				value: "getDiscover",
				action: "Discover available API capabilities",
				routing: {
					request: {
						method: "GET",
						url: "/discover"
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
			}
		],
		default: "getDiscover"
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
					"discover"
				],
				operation: [
					"getDiscover"
				]
			}
		},
		options: [
			{
				displayName: "Include",
				name: "include",
				type: "options",
				default: "schemas",
				options: [
					{
						name: "Schemas",
						value: "schemas"
					}
				],
				description: "Include additional data. Use \"schemas\" to inline request body schemas per endpoint, eliminating the need to fetch the full OpenAPI spec.",
				routing: {
					send: {
						type: "query",
						property: "include"
					}
				}
			},
			{
				displayName: "Operation",
				name: "operation",
				type: "string",
				default: "",
				description: "Filter to endpoints with a specific operation (e.g. \"read\", \"create\", \"list\")",
				routing: {
					send: {
						type: "query",
						property: "operation"
					}
				}
			},
			{
				displayName: "Resource",
				name: "resource",
				type: "string",
				default: "",
				description: "Filter to a specific resource (e.g. \"workflow\", \"tags\", \"credential\")",
				routing: {
					send: {
						type: "query",
						property: "resource"
					}
				}
			}
		]
	}
];
