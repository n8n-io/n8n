const TOOL_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

export function isImageFile(mimeType: unknown, source: 'input' | 'tool-output'): boolean {
	if (typeof mimeType !== 'string' || !mimeType.startsWith('image/')) return false;

	// Tool output uses the image formats shared by the model adapters.
	return source === 'input' || TOOL_IMAGE_MIME_TYPES.has(mimeType);
}
