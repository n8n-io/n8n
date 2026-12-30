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
					"dataTable"
				]
			}
		},
		options: [
			{
				name: "Add a Column to a Data Table",
				value: "createDataTableColumn",
				action: "Add a column to a data table",
				routing: {
					request: {
						method: "POST",
						url: "=/data-tables/{{ toPathSegment($parameter[\"dataTableId\"]) }}/columns"
					}
				}
			},
			{
				name: "Clear All Rows From a Data Table",
				value: "clearDataTableRows",
				action: "Clear all rows from a data table",
				routing: {
					request: {
						method: "DELETE",
						url: "=/data-tables/{{ toPathSegment($parameter[\"dataTableId\"]) }}/rows/clear"
					}
				}
			},
			{
				name: "Create a New Data Table",
				value: "createDataTable",
				action: "Create a new data table",
				routing: {
					request: {
						method: "POST",
						url: "/data-tables"
					}
				}
			},
			{
				name: "Delete a Column",
				value: "deleteDataTableColumn",
				action: "Delete a column",
				routing: {
					request: {
						method: "DELETE",
						url: "=/data-tables/{{ toPathSegment($parameter[\"dataTableId\"]) }}/columns/{{ toPathSegment($parameter[\"columnId\"]) }}"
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
				name: "Delete a Data Table",
				value: "deleteDataTable",
				action: "Delete a data table",
				routing: {
					request: {
						method: "DELETE",
						url: "=/data-tables/{{ toPathSegment($parameter[\"dataTableId\"]) }}"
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
				name: "Delete Rows From a Data Table",
				value: "deleteDataTableRows",
				action: "Delete rows from a data table",
				routing: {
					request: {
						method: "DELETE",
						url: "=/data-tables/{{ toPathSegment($parameter[\"dataTableId\"]) }}/rows/delete"
					}
				}
			},
			{
				name: "Get a Data Table",
				value: "getDataTable",
				action: "Get a data table",
				routing: {
					request: {
						method: "GET",
						url: "=/data-tables/{{ toPathSegment($parameter[\"dataTableId\"]) }}"
					}
				}
			},
			{
				name: "Insert Rows Into a Data Table",
				value: "createDataTableRows",
				action: "Insert rows into a data table",
				routing: {
					request: {
						method: "POST",
						url: "=/data-tables/{{ toPathSegment($parameter[\"dataTableId\"]) }}/rows"
					}
				}
			},
			{
				name: "List All Data Tables",
				value: "listDataTables",
				action: "List all data tables",
				routing: {
					request: {
						method: "GET",
						url: "/data-tables"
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
				name: "List Columns of a Data Table",
				value: "listDataTableColumns",
				action: "List columns of a data table",
				routing: {
					request: {
						method: "GET",
						url: "=/data-tables/{{ toPathSegment($parameter[\"dataTableId\"]) }}/columns"
					}
				}
			},
			{
				name: "List Data Table Dependencies",
				value: "getDataTableDependencies",
				action: "List data table dependencies",
				routing: {
					request: {
						method: "GET",
						url: "=/data-tables/{{ toPathSegment($parameter[\"dataTableId\"]) }}/dependencies"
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
				name: "List Rows of a Data Table",
				value: "listDataTableRows",
				action: "List rows of a data table",
				routing: {
					request: {
						method: "GET",
						url: "=/data-tables/{{ toPathSegment($parameter[\"dataTableId\"]) }}/rows"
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
				name: "Update a Column",
				value: "updateDataTableColumn",
				action: "Update a column",
				routing: {
					request: {
						method: "PATCH",
						url: "=/data-tables/{{ toPathSegment($parameter[\"dataTableId\"]) }}/columns/{{ toPathSegment($parameter[\"columnId\"]) }}"
					}
				}
			},
			{
				name: "Update a Data Table",
				value: "updateDataTable",
				action: "Update a data table",
				routing: {
					request: {
						method: "PATCH",
						url: "=/data-tables/{{ toPathSegment($parameter[\"dataTableId\"]) }}"
					}
				}
			},
			{
				name: "Update Rows in a Data Table",
				value: "updateDataTableRows",
				action: "Update rows in a data table",
				routing: {
					request: {
						method: "PATCH",
						url: "=/data-tables/{{ toPathSegment($parameter[\"dataTableId\"]) }}/rows/update"
					}
				}
			},
			{
				name: "Upsert a Row in a Data Table",
				value: "upsertDataTableRow",
				action: "Upsert a row in a data table",
				routing: {
					request: {
						method: "POST",
						url: "=/data-tables/{{ toPathSegment($parameter[\"dataTableId\"]) }}/rows/upsert"
					}
				}
			}
		],
		default: "listDataTables"
	},
	{
		displayName: "Data Table ID",
		name: "dataTableId",
		type: "string",
		default: "",
		description: "The ID of the data table",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"clearDataTableRows"
				]
			}
		}
	},
	{
		displayName: "Name",
		name: "name",
		type: "string",
		default: "",
		description: "Name of the data table",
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
					"dataTable"
				],
				operation: [
					"createDataTable"
				]
			}
		}
	},
	{
		displayName: "Columns",
		name: "columns",
		type: "json",
		default: "[]",
		description: "Column definitions for the table",
		routing: {
			send: {
				type: "body",
				property: "columns",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"createDataTable"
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
					"dataTable"
				],
				operation: [
					"createDataTable"
				]
			}
		},
		options: [
			{
				displayName: "File ID",
				name: "fileId",
				type: "string",
				default: "",
				description: "ID of a CSV file that you uploaded in the n8n editor. If you set it, n8n fills the new table with the rows from that file. Only a session-authenticated caller can upload a file, so an API-key caller cannot use this field.",
				routing: {
					send: {
						type: "body",
						property: "fileId"
					}
				}
			},
			{
				displayName: "Has Headers",
				name: "hasHeaders",
				type: "boolean",
				default: false,
				description: "Whether the first row of the CSV file holds the column names. Applies only when you set `fileId`. The default is true.",
				routing: {
					send: {
						type: "body",
						property: "hasHeaders"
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
				displayName: "Project ID",
				name: "projectId",
				type: "string",
				default: "",
				description: "ID of the project to create the table in. When omitted, the table is created in the user's personal project.",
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
		displayName: "Data Table ID",
		name: "dataTableId",
		type: "string",
		default: "",
		description: "The ID of the data table",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"createDataTableColumn"
				]
			}
		}
	},
	{
		displayName: "Name",
		name: "name",
		type: "string",
		default: "",
		description: "Column name. Must start with a letter; only letters, digits, and underscores after that; maximum 63 characters.",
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
					"dataTable"
				],
				operation: [
					"createDataTableColumn"
				]
			}
		}
	},
	{
		displayName: "Type",
		name: "type",
		type: "options",
		default: "",
		options: [
			{
				name: "Boolean",
				value: "boolean"
			},
			{
				name: "Date",
				value: "date"
			},
			{
				name: "Number",
				value: "number"
			},
			{
				name: "String",
				value: "string"
			}
		],
		description: "Column data type",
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
					"dataTable"
				],
				operation: [
					"createDataTableColumn"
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
					"dataTable"
				],
				operation: [
					"createDataTableColumn"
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
				displayName: "Index",
				name: "index",
				type: "number",
				default: 0,
				typeOptions: {
					minValue: 0
				},
				description: "Column position (optional, appended to end if omitted)",
				routing: {
					send: {
						type: "body",
						property: "index"
					}
				}
			}
		]
	},
	{
		displayName: "Data Table ID",
		name: "dataTableId",
		type: "string",
		default: "",
		description: "The ID of the data table",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"createDataTableRows"
				]
			}
		}
	},
	{
		displayName: "Data",
		name: "data",
		type: "json",
		default: "[]",
		description: "Array of rows to insert. Each row is an object with column names as keys.",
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
					"dataTable"
				],
				operation: [
					"createDataTableRows"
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
					"dataTable"
				],
				operation: [
					"createDataTableRows"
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
				displayName: "Return Type",
				name: "returnType",
				type: "options",
				default: "count",
				options: [
					{
						name: "All",
						value: "all"
					},
					{
						name: "Count",
						value: "count"
					},
					{
						name: "ID",
						value: "id"
					}
				],
				description: "Count returns the number of inserted rows. The ID option returns the ID of each inserted row. All returns the full data of each inserted row.",
				routing: {
					send: {
						type: "body",
						property: "returnType"
					}
				}
			}
		]
	},
	{
		displayName: "Data Table ID",
		name: "dataTableId",
		type: "string",
		default: "",
		description: "The ID of the data table",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"deleteDataTable"
				]
			}
		}
	},
	{
		displayName: "Data Table ID",
		name: "dataTableId",
		type: "string",
		default: "",
		description: "The ID of the data table",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"deleteDataTableColumn"
				]
			}
		}
	},
	{
		displayName: "Column ID",
		name: "columnId",
		type: "string",
		default: "",
		description: "The ID of the column",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"deleteDataTableColumn"
				]
			}
		}
	},
	{
		displayName: "Data Table ID",
		name: "dataTableId",
		type: "string",
		default: "",
		description: "The ID of the data table",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"deleteDataTableRows"
				]
			}
		}
	},
	{
		displayName: "Filter",
		name: "filter",
		type: "string",
		default: "",
		description: "JSON string of filter conditions. Required to prevent accidental deletion of all data.",
		routing: {
			send: {
				type: "query",
				property: "filter"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"deleteDataTableRows"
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
					"dataTable"
				],
				operation: [
					"deleteDataTableRows"
				]
			}
		},
		options: [
			{
				displayName: "Dry Run",
				name: "dryRun",
				type: "boolean",
				default: false,
				description: "Whether to preview which rows would be deleted without deleting them",
				routing: {
					send: {
						type: "query",
						property: "dryRun",
						value: "={{ String($value) }}"
					}
				}
			},
			{
				displayName: "Return Data",
				name: "returnData",
				type: "boolean",
				default: false,
				description: "Whether to return the deleted rows. When this is off, the operation returns true on success.",
				routing: {
					send: {
						type: "query",
						property: "returnData",
						value: "={{ String($value) }}"
					}
				}
			}
		]
	},
	{
		displayName: "Data Table ID",
		name: "dataTableId",
		type: "string",
		default: "",
		description: "The ID of the data table",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"getDataTable"
				]
			}
		}
	},
	{
		displayName: "Data Table ID",
		name: "dataTableId",
		type: "string",
		default: "",
		description: "The ID of the data table",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"getDataTableDependencies"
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
					"dataTable"
				],
				operation: [
					"getDataTableDependencies"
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
					"dataTable"
				],
				operation: [
					"getDataTableDependencies"
				],
				returnAll: [
					false
				]
			}
		}
	},
	{
		displayName: "Data Table ID",
		name: "dataTableId",
		type: "string",
		default: "",
		description: "The ID of the data table",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"listDataTableColumns"
				]
			}
		}
	},
	{
		displayName: "Data Table ID",
		name: "dataTableId",
		type: "string",
		default: "",
		description: "The ID of the data table",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"listDataTableRows"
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
								filter: "={{ $request.qs?.[\"filter\"] }}",
								sortBy: "={{ $request.qs?.[\"sortBy\"] }}",
								search: "={{ $request.qs?.[\"search\"] }}",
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
					"dataTable"
				],
				operation: [
					"listDataTableRows"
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
					"dataTable"
				],
				operation: [
					"listDataTableRows"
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
					"dataTable"
				],
				operation: [
					"listDataTableRows"
				]
			}
		},
		options: [
			{
				displayName: "Filter",
				name: "filter",
				type: "string",
				default: "",
				description: "JSON string of filter conditions",
				routing: {
					send: {
						type: "query",
						property: "filter"
					}
				}
			},
			{
				displayName: "Search",
				name: "search",
				type: "string",
				default: "",
				description: "Search text across all string columns",
				routing: {
					send: {
						type: "query",
						property: "search"
					}
				}
			},
			{
				displayName: "Sort By",
				name: "sortBy",
				type: "string",
				default: "",
				description: "Sort format: columnName:asc or columnName:desc",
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
								filter: "={{ $request.qs?.[\"filter\"] }}",
								sortBy: "={{ $request.qs?.[\"sortBy\"] }}",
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
					"dataTable"
				],
				operation: [
					"listDataTables"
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
					"dataTable"
				],
				operation: [
					"listDataTables"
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
					"dataTable"
				],
				operation: [
					"listDataTables"
				]
			}
		},
		options: [
			{
				displayName: "Filter",
				name: "filter",
				type: "string",
				default: "",
				description: "JSON string of filter conditions",
				routing: {
					send: {
						type: "query",
						property: "filter"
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
						name: "Size Asc",
						value: "size:asc"
					},
					{
						name: "Size Desc",
						value: "size:desc"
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
				description: "Sort format: field:asc or field:desc",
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
		displayName: "Data Table ID",
		name: "dataTableId",
		type: "string",
		default: "",
		description: "The ID of the data table",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"updateDataTable"
				]
			}
		}
	},
	{
		displayName: "Name",
		name: "name",
		type: "string",
		default: "",
		description: "New name for the data table",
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
					"dataTable"
				],
				operation: [
					"updateDataTable"
				]
			}
		}
	},
	{
		displayName: "Data Table ID",
		name: "dataTableId",
		type: "string",
		default: "",
		description: "The ID of the data table",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"updateDataTableColumn"
				]
			}
		}
	},
	{
		displayName: "Column ID",
		name: "columnId",
		type: "string",
		default: "",
		description: "The ID of the column",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"updateDataTableColumn"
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
					"dataTable"
				],
				operation: [
					"updateDataTableColumn"
				]
			}
		},
		options: [
			{
				displayName: "Index",
				name: "index",
				type: "number",
				default: 0,
				typeOptions: {
					minValue: 0
				},
				description: "New zero-based position for the column",
				routing: {
					send: {
						type: "body",
						property: "index"
					}
				}
			},
			{
				displayName: "Name",
				name: "name",
				type: "string",
				default: "",
				description: "Column name. Must start with a letter; only letters, digits, and underscores after that; maximum 63 characters.",
				routing: {
					send: {
						type: "body",
						property: "name"
					}
				}
			}
		]
	},
	{
		displayName: "Data Table ID",
		name: "dataTableId",
		type: "string",
		default: "",
		description: "The ID of the data table",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"updateDataTableRows"
				]
			}
		}
	},
	{
		displayName: "Filter",
		name: "filter",
		type: "json",
		default: "{}",
		description: "Filter conditions that select the rows to update",
		routing: {
			send: {
				type: "body",
				property: "filter",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"updateDataTableRows"
				]
			}
		}
	},
	{
		displayName: "Data",
		name: "data",
		type: "json",
		default: "{}",
		description: "Column values to update",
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
					"dataTable"
				],
				operation: [
					"updateDataTableRows"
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
					"dataTable"
				],
				operation: [
					"updateDataTableRows"
				]
			}
		},
		options: [
			{
				displayName: "Dry Run",
				name: "dryRun",
				type: "boolean",
				default: false,
				description: "Whether to preview the change without saving it",
				routing: {
					send: {
						type: "body",
						property: "dryRun"
					}
				}
			},
			{
				displayName: "Return Data",
				name: "returnData",
				type: "boolean",
				default: false,
				description: "Whether to return the updated rows. When this is off, the operation returns true on success.",
				routing: {
					send: {
						type: "body",
						property: "returnData"
					}
				}
			}
		]
	},
	{
		displayName: "Data Table ID",
		name: "dataTableId",
		type: "string",
		default: "",
		description: "The ID of the data table",
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"upsertDataTableRow"
				]
			}
		}
	},
	{
		displayName: "Filter",
		name: "filter",
		type: "json",
		default: "{}",
		description: "Filter conditions to match an existing row. If no row matches, n8n inserts a new row.",
		routing: {
			send: {
				type: "body",
				property: "filter",
				value: "={{ typeof $value === \"string\" ? $value.parseJson() : $value }}"
			}
		},
		required: true,
		displayOptions: {
			show: {
				resource: [
					"dataTable"
				],
				operation: [
					"upsertDataTableRow"
				]
			}
		}
	},
	{
		displayName: "Data",
		name: "data",
		type: "json",
		default: "{}",
		description: "Column values for the row",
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
					"dataTable"
				],
				operation: [
					"upsertDataTableRow"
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
					"dataTable"
				],
				operation: [
					"upsertDataTableRow"
				]
			}
		},
		options: [
			{
				displayName: "Dry Run",
				name: "dryRun",
				type: "boolean",
				default: false,
				description: "Whether to preview the change without saving it",
				routing: {
					send: {
						type: "body",
						property: "dryRun"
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
				displayName: "Return Data",
				name: "returnData",
				type: "boolean",
				default: false,
				description: "Whether to return the upserted rows. This returns the matching rows after an update, or the new row after an insert. When this is off, the operation returns true on success.",
				routing: {
					send: {
						type: "body",
						property: "returnData"
					}
				}
			}
		]
	}
];
