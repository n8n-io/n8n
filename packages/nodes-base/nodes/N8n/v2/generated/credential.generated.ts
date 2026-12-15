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
					"credential"
				]
			}
		},
		options: [
			{
				name: "Create a Credential",
				value: "createCredential",
				action: "Create a credential",
				routing: {
					request: {
						method: "POST",
						url: "/credentials"
					}
				}
			},
			{
				name: "Delete Credential by ID",
				value: "deleteCredential",
				action: "Delete credential by ID",
				routing: {
					request: {
						method: "DELETE",
						url: "=/credentials/{{ toPathSegment($parameter[\"credentialId\"]) }}"
					}
				}
			},
			{
				name: "Show Credential Data Schema",
				value: "getCredentialSchema",
				action: "Show credential data schema",
				routing: {
					request: {
						method: "GET",
						url: "=/credentials/schema/{{ toPathSegment($parameter[\"credentialTypeName\"]) }}"
					}
				}
			}
		],
		default: "createCredential"
	},
	{
		displayName: "Name",
		name: "name",
		type: "string",
		default: "",
		description: "The name of the credential",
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
					"credential"
				],
				operation: [
					"createCredential"
				]
			}
		}
	},
	{
		displayName: "Type",
		name: "type",
		type: "string",
		default: "",
		description: "The credential type",
		routing: {
			send: {
				type: "body",
				property: "type"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"credential"
				],
				operation: [
					"createCredential"
				]
			}
		}
	},
	{
		displayName: "Data",
		name: "data",
		type: "json",
		default: "{}",
		description: "The credential data. Fields also accept n8n expressions, which are strings that start with \"=\".",
		routing: {
			send: {
				type: "body",
				property: "data",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"credential"
				],
				operation: [
					"createCredential"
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
					"credential"
				],
				operation: [
					"createCredential"
				]
			}
		},
		options: [
			{
				displayName: "Description",
				name: "description",
				type: "string",
				default: "",
				description: "Plain text, up to 512 characters. A blank value is saved as null.",
				routing: {
					send: {
						type: "body",
						property: "description"
					}
				}
			},
			{
				displayName: "ID",
				name: "id",
				type: "string",
				default: "",
				description: "An unused credential ID of 1–16 letters, digits, underscores, or hyphens. The supplied ID is preserved exactly. Omit to generate an ID.",
				routing: {
					send: {
						type: "body",
						property: "id"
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
			},
			{
				displayName: "Is Resolvable",
				name: "isResolvable",
				type: "boolean",
				default: false,
				description: "Whether this credential has resolvable fields",
				routing: {
					send: {
						type: "body",
						property: "isResolvable"
					}
				}
			},
			{
				displayName: "Project ID",
				name: "projectId",
				type: "string",
				default: "",
				description: "Project to create the credential in. Defaults to the user's personal project.",
				routing: {
					send: {
						type: "body",
						property: "projectId"
					}
				}
			}
		]
	},
	{
		displayName: "Credential ID",
		name: "credentialId",
		type: "string",
		default: "",
		description: "The ID of the credential",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"credential"
				],
				operation: [
					"deleteCredential"
				]
			}
		}
	},
	{
		displayName: "Credential Type Name",
		name: "credentialTypeName",
		type: "string",
		default: "",
		description: "The credential type name that you want to get the schema for",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"credential"
				],
				operation: [
					"getCredentialSchema"
				]
			}
		}
	}
];
