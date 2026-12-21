const SCOPE_SEPARATOR = /[,\s]+/;

export function parseGoogleScopes(rawScopes: string): string[] {
	return rawScopes.replace(/\\n/g, '\n').trim().split(SCOPE_SEPARATOR).filter(Boolean);
}
