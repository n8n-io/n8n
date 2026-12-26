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
				name: "Get Credential by ID",
				value: "getCredential",
				action: "Get credential by ID",
				routing: {
					request: {
						method: "GET",
						url: "=/credentials/{{ toPathSegment($parameter[\"credentialId\"]) }}"
					}
				}
			},
			{
				name: "List Credential Dependencies",
				value: "getCredentialDependencies",
				action: "List credential dependencies",
				routing: {
					request: {
						method: "GET",
						url: "=/credentials/{{ toPathSegment($parameter[\"credentialId\"]) }}/dependencies"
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
				name: "List Credentials",
				value: "getCredentials",
				action: "List credentials",
				routing: {
					request: {
						method: "GET",
						url: "/credentials"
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
				name: "Show Credential Data Schema",
				value: "getCredentialSchema",
				action: "Show credential data schema",
				routing: {
					request: {
						method: "GET",
						url: "=/credentials/schema/{{ toPathSegment($parameter[\"credentialTypeName\"]) }}"
					}
				}
			},
			{
				name: "Test Credential by ID",
				value: "testCredential",
				action: "Test credential by ID",
				routing: {
					request: {
						method: "POST",
						url: "=/credentials/{{ toPathSegment($parameter[\"credentialId\"]) }}/test"
					}
				}
			},
			{
				name: "Transfer a Credential to Another Project",
				value: "transferCredential",
				action: "Transfer a credential to another project",
				routing: {
					request: {
						method: "PUT",
						url: "=/credentials/{{ toPathSegment($parameter[\"credentialId\"]) }}/transfer"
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
				name: "Update Credential by ID",
				value: "updateCredential",
				action: "Update credential by ID",
				routing: {
					request: {
						method: "PATCH",
						url: "=/credentials/{{ toPathSegment($parameter[\"credentialId\"]) }}"
					}
				}
			}
		],
		default: "getCredentials"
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
					"getCredential"
				]
			}
		}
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
					"getCredentialDependencies"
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
					"credential"
				],
				operation: [
					"getCredentialDependencies"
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
					"credential"
				],
				operation: [
					"getCredentialDependencies"
				],
				returnAll: [
					false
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
					"credential"
				],
				operation: [
					"getCredentials"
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
					"credential"
				],
				operation: [
					"getCredentials"
				],
				returnAll: [
					false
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
					"testCredential"
				]
			}
		}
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
					"transferCredential"
				]
			}
		}
	},
	{
		displayName: "Destination Project ID",
		name: "destinationProjectId",
		type: "string",
		default: "",
		description: "The ID of the project to transfer the credential to",
		routing: {
			send: {
				type: "body",
				property: "destinationProjectId"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"credential"
				],
				operation: [
					"transferCredential"
				]
			}
		}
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
					"updateCredential"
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
					"updateCredential"
				]
			}
		},
		options: [
			{
				displayName: "Data",
				name: "data",
				type: "json",
				default: "{}",
				description: "The credential data. Required when changing credential type. Fields also accept n8n expressions, which are strings that start with \"=\".",
				hint: "Replaces all stored data. To change only some keys, add Is Partial Data and turn it on.",
				routing: {
					send: {
						type: "body",
						property: "data",
						value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
					}
				}
			},
			{
				displayName: "Description",
				name: "description",
				type: "string",
				default: "",
				description: "Plain text, up to 512 characters. Send null or a blank value to clear it. Omit it to keep the stored value.",
				routing: {
					send: {
						type: "body",
						property: "description"
					}
				}
			},
			{
				displayName: "Is Global",
				name: "isGlobal",
				type: "boolean",
				default: false,
				description: "Whether this credential is available globally",
				routing: {
					send: {
						type: "body",
						property: "isGlobal"
					}
				}
			},
			{
				displayName: "Is Partial Data",
				name: "isPartialData",
				type: "boolean",
				default: true,
				description: "Whether to unredact and merge existing credential data with the provided data. If false, replaces the entire data object.",
				routing: {
					send: {
						type: "body",
						property: "isPartialData"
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
				}
			},
			{
				displayName: "Type",
				name: "type",
				type: "string",
				default: "",
				description: "The credential type. If changing type, data must also be provided.",
				routing: {
					send: {
						type: "body",
						property: "type"
					}
				}
			}
		]
	}
];
