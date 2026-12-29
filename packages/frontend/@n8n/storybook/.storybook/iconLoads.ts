import type { IconBodyLoader } from '@n8n/design-system/icons/lucide';

/** Shorter than Vitest's 30 s hook timeout, whose message does not name the icon. */
const ICON_LOAD_TIMEOUT_MS = 10_000;

interface IconLoad {
	icon: string;
	/** Gives an `Error` for a failed load. It never rejects, because in Storybook nothing waits for it. */
	outcome: Promise<Error | undefined>;
}

/** The loads that are not complete, and the failed ones. */
const openLoads = new Set<IconLoad>();

const toError = (reason: unknown) => (reason instanceof Error ? reason : new Error(String(reason)));

/** `N8nIcon` imports the `node:` icons itself, with no loader. The same import gives the same result. */
async function loadNodeIconSet(icon: string) {
	if (icon.startsWith('node:')) await import('@n8n/design-system/components/N8nIcon/node-icons');
}

/**
 * Records each load of `loader`, so that the visual tests can wait for it.
 * `N8nIcon` hides a failed load, so nothing in the page shows it.
 */
export function trackIconLoads(loader: IconBodyLoader): IconBodyLoader {
	return async (icon) => {
		const body = loader(icon);
		const load: IconLoad = {
			icon,
			outcome: Promise.all([body, loadNodeIconSet(icon)]).then(() => {
				openLoads.delete(load);
				return undefined;
			}, toError),
		};
		openLoads.add(load);
		return await body;
	};
}

/** Forgets the recorded loads, so a story does not fail for the story before it. */
export function resetIconLoads() {
	openLoads.clear();
}

/** A new task starts after Vue renders, because Vue renders in a microtask. */
const nextTask = async () => await new Promise<void>((resolve) => setTimeout(resolve));

/** Waits until all icons of the story are in the page. Throws if one fails or takes too long. */
export async function waitForIconLoads(storyId: string) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<Error>((resolve) => {
		timer = setTimeout(
			() => resolve(new Error(`did not load in ${ICON_LOAD_TIMEOUT_MS / 1000} s`)),
			ICON_LOAD_TIMEOUT_MS,
		);
	});

	try {
		// A complete load can start another one, for example for a fallback icon.
		while (openLoads.size > 0) {
			for (const { icon, outcome } of [...openLoads]) {
				const error = await Promise.race([outcome, timeout]);
				if (error) {
					throw new Error(`Story "${storyId}": icon "${icon}" failed: ${error.message}`, {
						cause: error,
					});
				}
			}
			await nextTask();
		}
	} finally {
		clearTimeout(timer);
	}
}
