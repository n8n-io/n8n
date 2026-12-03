export class ApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
		this.name = 'ApiError';
	}
}

type UnauthorizedHandler = () => void;

let onUnauthorized: UnauthorizedHandler | undefined;

/** Called when an API request returns 401 outside `/api/auth/*`, for example after the session expires. */
export function setUnauthorizedHandler(handler: UnauthorizedHandler) {
	onUnauthorized = handler;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Query = Record<string, string | number | undefined>;

function buildUrl(path: string, query?: Query) {
	const params = new URLSearchParams();
	for (const [key, value] of Object.entries(query ?? {})) {
		if (value !== undefined && value !== '') params.set(key, String(value));
	}
	const search = params.toString();
	return `/api${path}${search ? `?${search}` : ''}`;
}

async function readErrorMessage(response: Response): Promise<string> {
	try {
		const body: unknown = await response.json();
		if (body && typeof body === 'object' && 'message' in body && typeof body.message === 'string') {
			return body.message;
		}
	} catch {
		// The body is not JSON. Use the status text.
	}
	return response.statusText || `HTTP ${response.status}`;
}

export async function request<T>(
	method: Method,
	path: string,
	options: { body?: unknown; query?: Query } = {},
): Promise<T> {
	const hasBody = options.body !== undefined;
	const response = await fetch(buildUrl(path, options.query), {
		method,
		credentials: 'include',
		headers: {
			Accept: 'application/json',
			...(hasBody ? { 'Content-Type': 'application/json' } : {}),
		},
		body: hasBody ? JSON.stringify(options.body) : undefined,
	});

	if (!response.ok) {
		if (response.status === 401 && !path.startsWith('/auth/')) onUnauthorized?.();
		throw new ApiError(await readErrorMessage(response), response.status);
	}

	if (response.status === 204) return undefined as T;
	const text = await response.text();
	return (text ? JSON.parse(text) : undefined) as T;
}
