import bridge from './bridge.ts?raw';

// Only the host sandbox may render this document. The body contains executable app code.
export function buildMcpAppHtml(html: string): string {
	return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<script>${bridge}</script>
</head>
<body>${html}</body>
</html>`;
}
