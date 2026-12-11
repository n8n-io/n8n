/** Sky and ground colors of the preview images. */
const PREVIEW_COLORS = [
	['#8ec5fc', '#5b8c5a'],
	['#fbc2eb', '#a66cff'],
	['#fddb92', '#d1913c'],
	['#c2e9fb', '#3a7bd5'],
];

/**
 * A local preview image for the stories. A remote image depends on the network,
 * so the visual tests could not compare it.
 */
export function previewImage(index = 0): string {
	const [sky, ground] = PREVIEW_COLORS[index % PREVIEW_COLORS.length];
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 300 300"><rect width="300" height="300" fill="${sky}"/><circle cx="220" cy="80" r="36" fill="#fff8d6"/><path d="M0 220 L90 140 L170 210 L230 160 L300 220 V300 H0 Z" fill="${ground}"/></svg>`;
	return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
