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
					"tag"
				]
			}
		},
		options: [
			{
				name: "Create a Tag",
				value: "createTag",
				action: "Create a tag",
				routing: {
					request: {
						method: "POST",
						url: "/tags"
					}
				}
			},
			{
				name: "Delete a Tag",
				value: "deleteTag",
				action: "Delete a tag",
				routing: {
					request: {
						method: "DELETE",
						url: "=/tags/{{ toPathSegment($parameter[\"tagId\"]) }}"
					}
				}
			},
			{
				name: "Retrieve a Tag",
				value: "getTag",
				action: "Retrieve a tag",
				routing: {
					request: {
						method: "GET",
						url: "=/tags/{{ toPathSegment($parameter[\"tagId\"]) }}"
					}
				}
			},
			{
				name: "Retrieve All Tags",
				value: "getTags",
				action: "Retrieve all tags",
				routing: {
					request: {
						method: "GET",
						url: "/tags"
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
				name: "Update a Tag",
				value: "updateTag",
				action: "Update a tag",
				routing: {
					request: {
						method: "PUT",
						url: "=/tags/{{ toPathSegment($parameter[\"tagId\"]) }}"
					}
				}
			}
		],
		default: "getTags"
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
					"tag"
				],
				operation: [
					"createTag"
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
					"tag"
				],
				operation: [
					"createTag"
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
	},
	{
		displayName: "Tag ID",
		name: "tagId",
		type: "string",
		default: "",
		description: "The ID of the tag",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"tag"
				],
				operation: [
					"deleteTag"
				]
			}
		}
	},
	{
		displayName: "Tag ID",
		name: "tagId",
		type: "string",
		default: "",
		description: "The ID of the tag",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"tag"
				],
				operation: [
					"getTag"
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
					type: "generic",
					properties: {
						continue: "={{ !!$response.body?.nextCursor }}",
						request: {
							qs: {
								limit: "={{ $request.qs?.[\"limit\"] }}",
								cursor: "={{ $response.body?.nextCursor }}"
							}
						}
					}
				}
			}
		},
		displayOptions: {
			show: {
				resource: [
					"tag"
				],
				operation: [
					"getTags"
				]
			}
		}
	},
	{
		displayName: "Limit",
		name: "limit",
		type: "number",
		default: 100,
		typeOptions: {
			minValue: 1,
			maxValue: 250
		},
		description: "Max number of results to return",
		routing: {
			send: {
				type: "query",
				property: "limit"
			}
		},
		displayOptions: {
			show: {
				resource: [
					"tag"
				],
				operation: [
					"getTags"
				],
				returnAll: [
					false
				]
			}
		}
	},
	{
		displayName: "Tag ID",
		name: "tagId",
		type: "string",
		default: "",
		description: "The ID of the tag",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"tag"
				],
				operation: [
					"updateTag"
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
					"tag"
				],
				operation: [
					"updateTag"
				]
			}
		}
	}
];
