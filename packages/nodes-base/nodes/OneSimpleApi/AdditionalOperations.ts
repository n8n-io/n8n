import FormData from 'form-data';
import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
	INodePropertyOptions,
	RequestPath,
} from 'n8n-workflow';
import { NodeOperationError, requestPath, requestUrl } from 'n8n-workflow';

import { documentActions } from './DocumentOperations';

interface OsaField {
	name: string;
	label: string;
	type?: 'string' | 'number' | 'boolean' | 'json';
	required?: boolean;
	inPath?: boolean;
	header?: string;
	binaryInput?: boolean;
	sensitive?: boolean;
	description?: string;
}

export interface OsaOperation {
	label: string;
	value: string;
	method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
	path: (parameters: Record<string, string>) => RequestPath;
	fields: readonly OsaField[];
	binary?: boolean;
	binaryName?: string;
	imageOrJson?: boolean;
}

const field = (
	name: string,
	label: string,
	required = false,
	type: OsaField['type'] = 'string',
): OsaField => ({ name, label, required, type });

const url = field('url', 'URL', true);
const operation = (
	label: string,
	value: string,
	method: OsaOperation['method'],
	path: RequestPath,
	...fields: OsaField[]
): OsaOperation => ({ label, value, method, path: () => path, fields });

export const additionalActions: Record<string, readonly OsaOperation[]> = {
	account: [operation('Get Account', 'getAccount', 'GET', requestPath`/user`)],
	cache: [
		operation(
			'Cache Response',
			'cacheResponse',
			'POST',
			requestPath`/cache`,
			url,
			{
				...field('cache_duration', 'Cache Duration (Minutes)', true, 'number'),
				description:
					'Number of minutes to keep the response. The API accepts minutes, so the value is sent unchanged.',
			},
			field('http_method', 'Target HTTP Method (get or post)'),
			field('headers', 'Target Headers', false, 'json'),
			field('force', 'Force Refresh', false, 'boolean'),
		),
	],
	color: [
		operation(
			'Generate or Convert Color',
			'getColor',
			'GET',
			requestPath`/color`,
			field('text', 'Text or Color', true),
			field('hue', 'Hue', false, 'number'),
			field('saturation', 'Saturation', false, 'number'),
			field('lightness', 'Lightness', false, 'number'),
		),
	],
	countryDiscount: [
		operation(
			'Calculate Country Discount',
			'calculateDiscount',
			'GET',
			requestPath`/discount_calculator`,
			field('price', 'Price', true, 'number'),
			field('origin_country_code', 'Origin Country Code', true),
			field('destination_country_code', 'Destination Country Code'),
			field('destination_user_ip', 'Destination IP'),
			field('max_discount', 'Maximum Discount', false, 'number'),
		),
	],
	imageTransformation: [
		{
			...operation(
				'Transform Image',
				'transformImage',
				'POST',
				requestPath`/image_manager`,
				field('image', 'Image URL or Base64 Data', true),
				field('format', 'Format'),
				field('size', 'Size'),
				field('resize_mode', 'Resize Mode'),
				field('crop', 'Crop'),
				field('crop_mode', 'Crop Mode'),
				field('crop_x', 'Crop X', false, 'number'),
				field('crop_y', 'Crop Y', false, 'number'),
				field('rotate', 'Rotation'),
				field('flip', 'Flip'),
				field('filters', 'Filters'),
				field('border', 'Border'),
				field('border_color', 'Border Color'),
				field('border_method', 'Border Method'),
				field('remove_background', 'Remove Background', false, 'boolean'),
				field('upscale', 'Upscale', false, 'boolean'),
				field('optimize', 'Optimize', false, 'boolean'),
				field('force', 'Force Regeneration', false, 'boolean'),
				field('page', 'PDF Page', false, 'number'),
				field('quality', 'Quality', false, 'number'),
				field('metadata', 'Metadata'),
				field('background', 'Background'),
				field('widths', 'Responsive Widths'),
				field('delivery', 'Delivery'),
				field('expires_in', 'Link Lifetime (Seconds)', false, 'number'),
				field('overlay', 'Overlay Image'),
				field('overlay_width', 'Overlay Width', false, 'number'),
				field('overlay_position', 'Overlay Position'),
				field('text', 'Caption'),
				field('text_size', 'Caption Size', false, 'number'),
				field('text_color', 'Caption Color'),
				field('text_position', 'Caption Position'),
				field('trim', 'Trim Edges', false, 'boolean'),
				field('shadow', 'Add Shadow', false, 'boolean'),
				field('recipe', 'Recipe Name'),
			),
			imageOrJson: true,
		},
	],
	pageStatus: [
		operation('Check Page Status', 'checkPageStatus', 'GET', requestPath`/page_status`, {
			...url,
			description:
				'Public HTTPS URL to check. Returns HTTP status and TLS certificate details, including whether the certificate is post-quantum.',
		}),
	],
	readability: [
		operation(
			'Analyze Text',
			'analyzeText',
			'POST',
			requestPath`/readability`,
			field('text', 'Text', true),
		),
	],
	shortLink: [
		operation(
			'Create Short Link',
			'createShortLink',
			'POST',
			requestPath`/shortener/new`,
			url,
			field('custom_url', 'Custom Slug'),
			field('custom_url_incremental', 'Add Suffix on Collision', false, 'boolean'),
			field('single_use', 'Single Use', false, 'boolean'),
			field('temporary_redirect', 'Temporary Redirect', false, 'boolean'),
			field('forward_params', 'Forward Query Parameters', false, 'boolean'),
			field('start_date', 'Start Date'),
			field('end_date', 'End Date'),
		),
		operation(
			'List Short Links',
			'listShortLinks',
			'GET',
			requestPath`/shortener`,
			field('page', 'Page', false, 'number'),
		),
		operation(
			'Update Short Link',
			'updateShortLink',
			'PATCH',
			requestPath`/shortener`,
			field('url', 'Short URL', true),
			field('destination_url', 'Destination URL', true),
		),
		operation(
			'Deactivate Short Link',
			'deleteShortLink',
			'POST',
			requestPath`/shortener/delete`,
			field('url', 'Short URL', true),
		),
	],
	...documentActions,
};

export const additionalResources: INodePropertyOptions[] = [
	{ name: 'Account', value: 'account' },
	{ name: 'API Cache', value: 'cache' },
	{ name: 'Color', value: 'color' },
	{ name: 'Country Discount', value: 'countryDiscount' },
	{ name: 'File Management', value: 'fileManagement' },
	{ name: 'Image Recipe', value: 'imageRecipe' },
	{ name: 'Image Transformation', value: 'imageTransformation' },
	{ name: 'Page Status', value: 'pageStatus' },
	{ name: 'PDF Signing', value: 'pdfSigning' },
	{ name: 'Readability', value: 'readability' },
	{ name: 'Short Link', value: 'shortLink' },
];

function uiField(f: OsaField): INodeProperties {
	const { label, name, required, sensitive, binaryInput, description } = f;
	const type = f.type ?? 'string';
	return {
		name,
		displayName: label,
		type,
		required,
		description,
		default: binaryInput ? 'data' : type === 'boolean' ? false : type === 'number' ? 1 : '',
		...(sensitive ? { typeOptions: { password: true } } : {}),
	};
}

export const additionalProperties: INodeProperties[] = Object.entries(additionalActions).flatMap(
	([resource, operations]): INodeProperties[] => {
		const defaultOperation = operations[0].value;
		return [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: [resource] } },
				options: operations
					.map(({ label, value }) => ({ name: label, value, action: label }))
					.sort((a, b) => a.name.localeCompare(b.name)),
				default: defaultOperation,
			},
			...operations.flatMap(({ value, fields }): INodeProperties[] => {
				const displayOptions = { show: { resource: [resource], operation: [value] } };
				const optional = fields
					.filter((f) => !f.required)
					.map(uiField)
					.sort((a, b) => a.displayName.localeCompare(b.displayName));
				return [
					...fields.filter((f) => f.required).map((f) => ({ ...uiField(f), displayOptions })),
					...(optional.length
						? [
								{
									displayName: 'Options',
									name: 'options',
									type: 'collection' as const,
									placeholder: 'Add Option',
									default: {},
									options: optional,
									displayOptions,
								},
							]
						: []),
				];
			}),
		];
	},
);

function appendFormField(form: FormData, name: string, value: unknown) {
	if (value === null || value === undefined) return;
	if (Array.isArray(value)) {
		value.forEach((item, i) => appendFormField(form, `${name}[${i}]`, item));
	} else if (typeof value === 'object') {
		for (const [key, item] of Object.entries(value)) appendFormField(form, `${name}[${key}]`, item);
	} else {
		form.append(name, typeof value === 'boolean' ? (value ? '1' : '0') : String(value));
	}
}

export async function executeAdditionalAction(
	this: IExecuteFunctions,
	action: OsaOperation,
	index: number,
): Promise<INodeExecutionData[]> {
	const query: IDataObject = { output: 'json' };
	const payload: IDataObject = {};
	const path: Record<string, string> = {};
	const credentials = await this.getCredentials('oneSimpleApi');
	const headers: Record<string, string> = {
		Authorization: `Bearer ${credentials.apiToken as string}`,
		Accept: 'application/json',
	};
	const options = action.fields.some((f) => !f.required)
		? (this.getNodeParameter('options', index, {}) as IDataObject)
		: {};
	let form: FormData | undefined;
	for (const f of action.fields) {
		let value = f.required ? this.getNodeParameter(f.name, index) : options[f.name];
		if (value === undefined || value === null || value === '') continue;
		if (f.type === 'json' && typeof value === 'string') {
			try {
				value = JSON.parse(value) as IDataObject;
			} catch {
				throw new NodeOperationError(this.getNode(), `${f.label} must contain valid JSON`, {
					itemIndex: index,
				});
			}
		}
		if (f.inPath) path[f.name] = String(value);
		else if (f.header) headers[f.header] = String(value);
		else if (f.binaryInput) {
			const property = String(value);
			const file = this.helpers.assertBinaryData(index, property);
			const bytes = await this.helpers.getBinaryDataBuffer(index, property);
			form = new FormData();
			form.append(f.name, bytes, {
				filename: file.fileName ?? 'document.pdf',
				contentType: 'application/pdf',
			});
		} else {
			(action.method === 'GET' ? query : payload)[f.name] = value;
		}
	}
	if (form) {
		for (const [key, value] of Object.entries(payload)) appendFormField(form, key, value);
		Object.assign(headers, form.getHeaders());
	}
	let response: unknown = await this.helpers.httpRequest({
		method: action.method,
		url: requestUrl`https://onesimpleapi.com/api${action.path(path)}`,
		qs: query,
		headers,
		disableFollowRedirect: true,
		...(form ? { body: form } : Object.keys(payload).length ? { body: payload } : {}),
		...(action.binary || action.imageOrJson
			? {
					encoding: 'arraybuffer' as const,
					json: false,
					returnFullResponse: Boolean(action.imageOrJson),
				}
			: { json: true }),
	});
	if (action.imageOrJson) {
		const full = response as { body: Buffer | ArrayBuffer; headers: Record<string, string> };
		const mimeType = full.headers['content-type']?.split(';', 1)[0];
		const bytes = Buffer.isBuffer(full.body) ? full.body : Buffer.from(full.body);
		if (mimeType?.startsWith('image/')) {
			return [
				{
					json: {},
					pairedItem: { item: index },
					binary: { data: await this.helpers.prepareBinaryData(bytes, undefined, mimeType) },
				},
			];
		}
		response = JSON.parse(bytes.toString('utf8')) as unknown;
	}
	if (action.binary) {
		const bytes = Buffer.isBuffer(response) ? response : Buffer.from(response as ArrayBuffer);
		return [
			{
				json: {},
				pairedItem: { item: index },
				binary: {
					data: await this.helpers.prepareBinaryData(bytes, action.binaryName, 'application/pdf'),
				},
			},
		];
	}
	const data = Array.isArray(response) ? response : [response];
	return data.map((entry: unknown) => ({
		json:
			entry && typeof entry === 'object' && !Array.isArray(entry)
				? (entry as IDataObject)
				: { data: (entry as IDataObject[string]) ?? null },
		pairedItem: { item: index },
	}));
}
