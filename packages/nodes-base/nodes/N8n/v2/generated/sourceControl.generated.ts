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
					"sourceControl"
				]
			}
		},
		options: [
			{
				name: "Preview Pending Source Control Changes",
				value: "getSourceControlStatus",
				action: "Preview pending source control changes",
				routing: {
					request: {
						method: "GET",
						url: "/source-control/status"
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
				name: "Pull Changes From the Remote Repository",
				value: "pullSourceControl",
				action: "Pull changes from the remote repository",
				routing: {
					request: {
						method: "POST",
						url: "/source-control/pull"
					}
				}
			},
			{
				name: "Push Local Source Control Changes",
				value: "pushSourceControl",
				action: "Push local source control changes",
				routing: {
					request: {
						method: "POST",
						url: "/source-control/push"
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
		default: "getSourceControlStatus"
	},
	{
		displayName: "Direction",
		name: "direction",
		type: "options",
		default: "push",
		options: [
			{
				name: "Pull",
				value: "pull"
			},
			{
				name: "Push",
				value: "push"
			}
		],
		routing: {
			send: {
				type: "query",
				property: "direction"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"sourceControl"
				],
				operation: [
					"getSourceControlStatus"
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
					"sourceControl"
				],
				operation: [
					"pullSourceControl"
				]
			}
		},
		options: [
			{
				displayName: "Auto Publish",
				name: "autoPublish",
				type: "options",
				default: "none",
				options: [
					{
						name: "All",
						value: "all"
					},
					{
						name: "None",
						value: "none"
					},
					{
						name: "Published",
						value: "published"
					}
				],
				description: "Which imported workflows to publish. None keeps the local published state. All publishes all imported workflows. Published publishes only the workflows that were published before the import.",
				routing: {
					send: {
						type: "body",
						property: "autoPublish"
					}
				}
			},
			{
				displayName: "Force",
				name: "force",
				type: "boolean",
				default: false,
				description: "Whether to discard local changes and force the pull to complete",
				routing: {
					send: {
						type: "body",
						property: "force"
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
	},
	{
		displayName: "Commit Message",
		name: "commitMessage",
		type: "string",
		default: "",
		description: "Message of the Git commit",
		routing: {
			send: {
				type: "body",
				property: "commitMessage"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"sourceControl"
				],
				operation: [
					"pushSourceControl"
				]
			}
		}
	},
	{
		displayName: "File Names",
		name: "fileNames",
		type: "json",
		default: "[]",
		hint: "For example [{\"id\": \"2tUt1wbLX592XDdX\", \"type\": \"workflow\"}]",
		routing: {
			send: {
				type: "body",
				property: "fileNames",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"sourceControl"
				],
				operation: [
					"pushSourceControl"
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
					"sourceControl"
				],
				operation: [
					"pushSourceControl"
				]
			}
		},
		options: [
			{
				displayName: "Force",
				name: "force",
				type: "boolean",
				default: false,
				description: "Whether to push even with conflicts. This overwrites remote commits that the instance has not pulled.",
				routing: {
					send: {
						type: "body",
						property: "force"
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
