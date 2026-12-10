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
					"project"
				]
			}
		},
		options: [
			{
				name: "Add One or More Users to a Project",
				value: "addUsersToProject",
				action: "Add one or more users to a project",
				routing: {
					request: {
						method: "POST",
						url: "=/projects/{{ toPathSegment($parameter[\"projectId\"]) }}/users"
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
		default: "addUsersToProject"
	},
	{
		displayName: "Project ID",
		name: "projectId",
		type: "string",
		default: "",
		description: "The ID of the project",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"project"
				],
				operation: [
					"addUsersToProject"
				]
			}
		}
	},
	{
		displayName: "User ID",
		name: "userId",
		type: "string",
		default: "",
		description: "The unique identifier of the user",
		routing: {
			send: {
				type: "body",
				property: "relations[0].userId"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"project"
				],
				operation: [
					"addUsersToProject"
				]
			}
		}
	},
	{
		displayName: "Role Name or ID",
		name: "role",
		type: "options",
		default: "project:viewer",
		description: "Choose from the list, or specify an ID using an <a href=\"https://docs.n8n.io/code/expressions/\">expression</a>",
		typeOptions: {
			loadOptionsMethod: "getProjectRoles"
		},
		routing: {
			send: {
				type: "body",
				property: "relations[0].role"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"project"
				],
				operation: [
					"addUsersToProject"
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
					"project"
				],
				operation: [
					"addUsersToProject"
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
	}
];
