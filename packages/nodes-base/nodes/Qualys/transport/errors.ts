const REDACTED = '[redacted]';
const MAX_LENGTH = 2_000;

/** Mask credentials in text that n8n shows in the UI and stores with the execution. */
export function redactSecrets(text: string, secret = ''): string {
	const masked = (secret ? text.split(secret).join(REDACTED) : text)
		.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi, `$1 ${REDACTED}`)
		.replace(/\b(client_?secret|password|access_token|token)=[^&\s"']*/gi, `$1=${REDACTED}`)
		.replace(/\beyJ[\w-]*\.[\w-]*\.[\w-]*/g, REDACTED);

	return masked.length > MAX_LENGTH ? `${masked.slice(0, MAX_LENGTH)}…` : masked;
}
