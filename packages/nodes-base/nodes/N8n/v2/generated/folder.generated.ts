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
					"folder"
				]
			}
		},
		options: [
			{
				name: "Create a Folder",
				value: "createFolder",
				action: "Create a folder",
				routing: {
					request: {
						method: "POST",
						url: "=/projects/{{ toPathSegment($parameter[\"projectId\"]) }}/folders"
					}
				}
			},
			{
				name: "Delete a Folder",
				value: "deleteFolder",
				action: "Delete a folder",
				routing: {
					request: {
						method: "DELETE",
						url: "=/projects/{{ toPathSegment($parameter[\"projectId\"]) }}/folders/{{ toPathSegment($parameter[\"folderId\"]) }}"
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
				name: "Get Folder Details",
				value: "getFolder",
				action: "Get folder details",
				routing: {
					request: {
						method: "GET",
						url: "=/projects/{{ toPathSegment($parameter[\"projectId\"]) }}/folders/{{ toPathSegment($parameter[\"folderId\"]) }}"
					}
				}
			},
			{
				name: "Retrieve Folders",
				value: "listFolders",
				action: "Retrieve folders",
				routing: {
					request: {
						method: "GET",
						url: "=/projects/{{ toPathSegment($parameter[\"projectId\"]) }}/folders"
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
				name: "Update a Folder",
				value: "updateFolder",
				action: "Update a folder",
				routing: {
					request: {
						method: "PATCH",
						url: "=/projects/{{ toPathSegment($parameter[\"projectId\"]) }}/folders/{{ toPathSegment($parameter[\"folderId\"]) }}"
					}
				}
			}
		],
		default: "listFolders"
	},
	{
		displayName: "Project ID",
		name: "projectId",
		type: "string",
		default: "",
		description: "The ID of the project, or `personal` for the calling user's own personal project",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"folder"
				],
				operation: [
					"createFolder"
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
					"folder"
				],
				operation: [
					"createFolder"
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
					"folder"
				],
				operation: [
					"createFolder"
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
			},
			{
				displayName: "Parent Folder ID",
				name: "parentFolderId",
				type: "string",
				default: "",
				routing: {
					send: {
						type: "body",
						property: "parentFolderId"
					}
				}
			}
		]
	},
	{
		displayName: "Project ID",
		name: "projectId",
		type: "string",
		default: "",
		description: "The ID of the project, or `personal` for the calling user's own personal project",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"folder"
				],
				operation: [
					"deleteFolder"
				]
			}
		}
	},
	{
		displayName: "Folder ID",
		name: "folderId",
		type: "string",
		default: "",
		description: "The ID of the folder",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"folder"
				],
				operation: [
					"deleteFolder"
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
					"folder"
				],
				operation: [
					"deleteFolder"
				]
			}
		},
		options: [
			{
				displayName: "Transfer To Folder ID",
				name: "transferToFolderId",
				type: "string",
				default: "",
				description: "Optional target folder ID to move workflows and sub-folders into before deleting",
				routing: {
					send: {
						type: "query",
						property: "transferToFolderId"
					}
				}
			}
		]
	},
	{
		displayName: "Project ID",
		name: "projectId",
		type: "string",
		default: "",
		description: "The ID of the project, or `personal` for the calling user's own personal project",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"folder"
				],
				operation: [
					"getFolder"
				]
			}
		}
	},
	{
		displayName: "Folder ID",
		name: "folderId",
		type: "string",
		default: "",
		description: "The ID of the folder",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"folder"
				],
				operation: [
					"getFolder"
				]
			}
		}
	},
	{
		displayName: "Project ID",
		name: "projectId",
		type: "string",
		default: "",
		description: "The ID of the project, or `personal` for the calling user's own personal project",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"folder"
				],
				operation: [
					"listFolders"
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
					type: "offset",
					properties: {
						limitParameter: "take",
						offsetParameter: "skip",
						pageSize: 100,
						type: "query"
					}
				}
			}
		},
		displayOptions: {
			show: {
				resource: [
					"folder"
				],
				operation: [
					"listFolders"
				]
			}
		}
	},
	{
		displayName: "Limit",
		name: "take",
		type: "number",
		default: 100,
		description: "Max number of results to return",
		typeOptions: {
			minValue: 1
		},
		routing: {
			send: {
				type: "query",
				property: "take"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"folder"
				],
				operation: [
					"listFolders"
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
					"folder"
				],
				operation: [
					"listFolders"
				]
			}
		},
		options: [
			{
				displayName: "Filter",
				name: "filter",
				type: "string",
				default: "",
				description: "JSON-encoded filter object. Supported fields — parentFolderId, name, tags (array of tag names), excludeFolderIdAndDescendants.",
				routing: {
					send: {
						type: "query",
						property: "filter"
					}
				}
			},
			{
				displayName: "Select",
				name: "select",
				type: "string",
				default: "",
				description: "JSON-encoded array of fields to include. Valid fields — id, name, createdAt, updatedAt, project, tags, parentFolder, workflowCount, subFolderCount, path.",
				placeholder: "[\"name\",\"workflowCount\"]",
				routing: {
					send: {
						type: "query",
						property: "select"
					}
				}
			},
			{
				displayName: "Sort By",
				name: "sortBy",
				type: "options",
				default: "",
				options: [
					{
						name: "Created At Asc",
						value: "createdAt:asc"
					},
					{
						name: "Created At Desc",
						value: "createdAt:desc"
					},
					{
						name: "Name Asc",
						value: "name:asc"
					},
					{
						name: "Name Desc",
						value: "name:desc"
					},
					{
						name: "Updated At Asc",
						value: "updatedAt:asc"
					},
					{
						name: "Updated At Desc",
						value: "updatedAt:desc"
					}
				],
				description: "Sort order for results",
				routing: {
					send: {
						type: "query",
						property: "sortBy"
					}
				}
			}
		]
	},
	{
		displayName: "Project ID",
		name: "projectId",
		type: "string",
		default: "",
		description: "The ID of the project, or `personal` for the calling user's own personal project",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"folder"
				],
				operation: [
					"updateFolder"
				]
			}
		}
	},
	{
		displayName: "Folder ID",
		name: "folderId",
		type: "string",
		default: "",
		description: "The ID of the folder",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"folder"
				],
				operation: [
					"updateFolder"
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
					"folder"
				],
				operation: [
					"updateFolder"
				]
			}
		},
		options: [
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
				}
			},
			{
				displayName: "Parent Folder ID",
				name: "parentFolderId",
				type: "string",
				default: "",
				description: "ID of the parent folder to move this folder into. Set to \"0\" to move the folder to the project root.",
				routing: {
					send: {
						type: "body",
						property: "parentFolderId"
					}
				}
			}
		]
	}
];
