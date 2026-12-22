import type { Citation } from 'ai';

type WebSource = { url: string; title?: string };
const MAX_SOURCES = 16;

function webSource(source: Citation['source']): WebSource | undefined {
	if (source.sourceType !== 'url' || !/^https?:\/\//i.test(source.url)) return;
	const url = URL.parse(source.url);
	if (!url || url.username || url.password || url.href.length > 2048 || url.href.includes('\\')) {
		return;
	}
	const title = source.title?.trim().slice(0, 256);
	return { url: url.href, ...(title && { title }) };
}

/** Prefer the cited pages over a provider's list of all search results. */
export class WebSources {
	private readonly results = new Map<string, WebSource>();
	private readonly cited = new Map<string, WebSource>();

	addResult(source: Citation['source']) {
		const result = webSource(source);
		if (result && this.results.size < MAX_SOURCES) this.results.set(result.url, result);
	}

	/** Keep the provider's Markdown. Add missing links at the end of the streamed text block. */
	links(text: string, citations: Citation[]): string {
		let links = '';
		for (const { source } of citations) {
			if (this.cited.size >= MAX_SOURCES) break;
			if (source.sourceType !== 'url') continue;
			const result = webSource(source);
			if (!result || this.cited.has(result.url)) continue;
			this.cited.set(result.url, result);
			if (!text.includes(source.url) && !text.includes(result.url)) {
				const host = new URL(result.url).hostname;
				const label = /^[a-z0-9.-]+$/i.test(host) ? host : this.cited.size;
				links += ` [${label}](<${result.url}>)`;
			}
		}
		return links;
	}

	list(): WebSource[] {
		return Array.from((this.cited.size ? this.cited : this.results).values());
	}
}
