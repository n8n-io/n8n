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
	}
];
