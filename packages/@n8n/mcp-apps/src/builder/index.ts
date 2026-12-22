import { baseStyles } from './base-styles';
import bridge from './bridge.ts?raw';

type McpAppSource = {
	/** A lowercase slug. */
	id: string;
	html: string;
	/** Validated domains, without a scheme. The app can load images from them. */
	imageDomains?: string[];
};

// Only the host sandbox may render this document. The body contains executable app code.
export function buildMcpAppHtml({ id, html, imageDomains = [] }: McpAppSource): string {
	const images = ['data:', ...imageDomains.map((domain) => `https://${domain}`)].join(' ');
	return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src ${images}">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="n8n-mcp-app" content="${id}">
<style>${baseStyles}</style>
<script>${bridge}</script>
</head>
<body>${html}</body>
</html>`;
}
