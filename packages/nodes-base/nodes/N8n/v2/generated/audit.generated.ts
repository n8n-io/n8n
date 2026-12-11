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
					"audit"
				]
			}
		},
		options: [
			{
				name: "Generate an Audit",
				value: "generateAudit",
				action: "Generate an audit",
				routing: {
					request: {
						method: "POST",
						url: "/audit"
					}
				}
			}
		],
		default: "generateAudit"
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
					"audit"
				],
				operation: [
					"generateAudit"
				]
			}
		},
		options: [
			{
				displayName: "Categories",
				name: "categories",
				type: "multiOptions",
				default: [],
				options: [
					{
						name: "Credentials",
						value: "credentials"
					},
					{
						name: "Database",
						value: "database"
					},
					{
						name: "Filesystem",
						value: "filesystem"
					},
					{
						name: "Instance",
						value: "instance"
					},
					{
						name: "Nodes",
						value: "nodes"
					}
				],
				routing: {
					send: {
						type: "body",
						property: "additionalOptions.categories"
					}
				}
			},
			{
				displayName: "Days Abandoned Workflow",
				name: "daysAbandonedWorkflow",
				type: "number",
				default: 90,
				description: "Days for a workflow to be considered abandoned if not executed",
				routing: {
					send: {
						type: "body",
						property: "additionalOptions.daysAbandonedWorkflow"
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
			}
		]
	}
];
