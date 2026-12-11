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
					"user"
				]
			}
		},
		options: [
			{
				name: "Get User by ID/Email",
				value: "getUser",
				action: "Get user by ID/Email",
				routing: {
					request: {
						method: "GET",
						url: "=/users/{{ toPathSegment($parameter[\"userId\"]) }}"
					}
				}
			}
		],
		default: "getUser"
	},
	{
		displayName: "User ID",
		name: "userId",
		type: "string",
		default: "",
		description: "The ID or email of the user",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"user"
				],
				operation: [
					"getUser"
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
					"user"
				],
				operation: [
					"getUser"
				]
			}
		},
		options: [
			{
				displayName: "Include Role",
				name: "includeRole",
				type: "boolean",
				default: false,
				routing: {
					send: {
						type: "query",
						property: "includeRole",
						value: "={{ String($value) }}"
					}
				}
			}
		]
	}
];
