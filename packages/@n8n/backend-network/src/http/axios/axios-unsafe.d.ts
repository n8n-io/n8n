// axios ships no types for its `unsafe` entry points.
declare module 'axios/unsafe/core/buildFullPath.js' {
	export default function buildFullPath(
		baseURL: string | undefined,
		requestedURL: string,
		allowAbsoluteUrls?: boolean,
	): string;
}
