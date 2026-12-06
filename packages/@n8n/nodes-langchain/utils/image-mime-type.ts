const TOOL_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

export function getImageMimeType(
	mimeType: unknown,
	source: 'input' | 'tool-output',
): string | undefined {
	if (typeof mimeType !== 'string') return undefined;
	if (source === 'input') return mimeType.startsWith('image/') ? mimeType : undefined;

	const essence = mimeType.split(';')[0].trim().toLowerCase();
	const normalized = essence === 'image/jpg' ? 'image/jpeg' : essence;
	// Tool output uses the image formats shared by the model adapters.
	return TOOL_IMAGE_MIME_TYPES.has(normalized) ? normalized : undefined;
}
