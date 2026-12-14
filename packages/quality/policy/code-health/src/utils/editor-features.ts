/** The feature folders of the editor shell, relative to the repository root. */
export const EDITOR_FEATURES_PATH = 'packages/frontend/editor-ui/src/features';

/** A folder of `src/features` that groups features. Each folder in it is one feature. */
const GROUP_FOLDERS = new Set([
	'ai',
	'collaboration',
	'core',
	'execution',
	'integrations',
	'ndv',
	'settings',
	'shared',
	'workflows',
]);

/**
 * The feature folder that owns a file: `agents`, or `ai/chatHub` in a group folder.
 *
 * @param relativePath POSIX path of the file, relative to `src/features`.
 * @returns `undefined` when the file is directly in `src/features` or directly in a group folder.
 */
export function featureFolderOf(relativePath: string): string | undefined {
	const [first, second, third] = relativePath.split('/');
	if (second === undefined) return undefined;
	if (!GROUP_FOLDERS.has(first)) return first;
	return third === undefined ? undefined : `${first}/${second}`;
}
