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
					"communityPackage"
				]
			}
		},
		options: [
			{
				name: "Install a Community Package",
				value: "installPackage",
				action: "Install a community package",
				routing: {
					request: {
						method: "POST",
						url: "/community-packages"
					}
				}
			},
			{
				name: "List Installed Community Packages",
				value: "getInstalledPackages",
				action: "List installed community packages",
				routing: {
					request: {
						method: "GET",
						url: "/community-packages"
					}
				}
			},
			{
				name: "Uninstall a Community Package",
				value: "uninstallPackage",
				action: "Uninstall a community package",
				routing: {
					request: {
						method: "DELETE",
						url: "=/community-packages/{{ toPathSegment($parameter[\"name\"]) }}"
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
				name: "Update a Community Package",
				value: "updatePackage",
				action: "Update a community package",
				routing: {
					request: {
						method: "PATCH",
						url: "=/community-packages/{{ toPathSegment($parameter[\"name\"]) }}"
					}
				}
			}
		],
		default: "getInstalledPackages"
	},
	{
		displayName: "Name",
		name: "name",
		type: "string",
		default: "",
		description: "Name of the npm package. Unscoped names start with n8n-nodes-. Scoped names use the @[author]/n8n-nodes- form.",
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
					"communityPackage"
				],
				operation: [
					"installPackage"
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
					"communityPackage"
				],
				operation: [
					"installPackage"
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
				displayName: "Version",
				name: "version",
				type: "string",
				default: "",
				description: "Semver version or npm dist-tag, such as latest or beta. When unverified packages are disabled, only versions verified by n8n can be installed.",
				routing: {
					send: {
						type: "body",
						property: "version"
					}
				}
			}
		]
	},
	{
		displayName: "Package Name or ID",
		name: "name",
		type: "options",
		default: "",
		description: "Choose from the list, or specify an ID using an <a href=\"https://docs.n8n.io/code/expressions/\">expression</a>",
		typeOptions: {
			loadOptionsMethod: "getCommunityPackages"
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"communityPackage"
				],
				operation: [
					"uninstallPackage"
				]
			}
		}
	},
	{
		displayName: "Package Name or ID",
		name: "name",
		type: "options",
		default: "",
		description: "Choose from the list, or specify an ID using an <a href=\"https://docs.n8n.io/code/expressions/\">expression</a>",
		typeOptions: {
			loadOptionsMethod: "getCommunityPackages"
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"communityPackage"
				],
				operation: [
					"updatePackage"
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
					"communityPackage"
				],
				operation: [
					"updatePackage"
				]
			}
		},
		options: [
			{
				displayName: "Version",
				name: "version",
				type: "string",
				default: "",
				description: "Semver version or npm dist-tag to update to, such as latest or beta. When unverified packages are disabled, only versions verified by n8n can be installed.",
				routing: {
					send: {
						type: "body",
						property: "version"
					}
				}
			}
		]
	}
];
