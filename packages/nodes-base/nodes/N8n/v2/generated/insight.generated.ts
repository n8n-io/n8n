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
					"insight"
				]
			}
		},
		options: [
			{
				name: "Retrieve Insights Summary",
				value: "getInsightsSummary",
				action: "Retrieve insights summary",
				routing: {
					request: {
						method: "GET",
						url: "/insights/summary"
					}
				}
			}
		],
		default: "getInsightsSummary"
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
					"insight"
				],
				operation: [
					"getInsightsSummary"
				]
			}
		},
		options: [
			{
				displayName: "End Date",
				name: "endDate",
				type: "dateTime",
				default: "",
				hint: "Uses the workflow timezone",
				description: "ISO 8601 end date. Defaults to now.",
				routing: {
					send: {
						type: "query",
						property: "endDate",
						value: "={{ $value ? DateTime.fromISO($value).toISO() : undefined }}"
					}
				}
			},
			{
				displayName: "Project ID",
				name: "projectId",
				type: "string",
				default: "",
				description: "Project identifier to filter insights by project",
				routing: {
					send: {
						type: "query",
						property: "projectId"
					}
				}
			},
			{
				displayName: "Start Date",
				name: "startDate",
				type: "dateTime",
				default: "",
				hint: "Uses the workflow timezone",
				description: "ISO 8601 start date. Defaults to 7 days ago.",
				routing: {
					send: {
						type: "query",
						property: "startDate",
						value: "={{ $value ? DateTime.fromISO($value).toISO() : undefined }}"
					}
				}
			}
		]
	}
];
