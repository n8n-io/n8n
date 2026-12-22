import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { realpath } from 'node:fs/promises';
import path from 'node:path';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';

import { toNodeTranslationFile, type LocaleTranslationFiles } from './node-translations';
import { isSameOrInside, readLocaleFile, type LocaleFileResult } from './read-locale-file';

const DIST_FOLDER = 'dist';
const TRANSLATIONS_FOLDER = 'translations';
const FILE_EXTENSION = '.json';

/** The file of a node with much text has less than 1 MB. */
const MAX_FILE_SIZE_MB = 10;

/** The kind of a type, which is also the name of the folder of its files. */
type Kind = 'nodes' | 'credentials';

/** The node name without the package name, for example `example` for `CUSTOM.example`. */
const toNodeName = (type: string) => type.slice(type.indexOf('.') + 1);

/** A name that cannot point to a different folder. */
const isFileName = (name: string) =>
	name !== '' && !name.startsWith('.') && !name.includes('/') && !name.includes(path.sep);

type PackageFile = {
	file: string;
	/** The folder of the language in the package, with its symlinks resolved. */
	languageDir: string;
};

/**
 * Reads the translation files that a node package ships:
 *
 *   <package>/dist/translations/<locale>/nodes/<node name>.json
 *   <package>/dist/translations/<locale>/credentials/<credential type>.json
 *
 * A file has the format of a file of the operator in the locales folder.
 *
 * n8n finds a file from the node or credential type, and not from the package: it uses the
 * package that holds the source file of the type. So a package cannot change the text of a type
 * of a different package.
 *
 * The service does not know the languages of the instance. `NodeTranslationsService` calls it
 * only for a language that the locales folder supplies, and applies the file of the operator
 * after the file of the package.
 */
@Service()
export class PackageTranslationsService {
	constructor(
		private readonly logger: Logger,
		private readonly loadNodesAndCredentials: LoadNodesAndCredentials,
	) {}

	/** Reads the file of one node type. A bad file gives no warning. */
	async readNodeFile(code: string, type: string): Promise<LocaleFileResult> {
		const packageFile = await this.locate('nodes', type, code, new Map());
		if (!packageFile) return { status: 'missing' };

		return await readLocaleFile(packageFile.file, packageFile.languageDir, MAX_FILE_SIZE_MB);
	}

	/**
	 * Reads the files of all installed packages for one language. A bad file never throws. The
	 * log names the file, and n8n does not use its text.
	 */
	async loadFiles(code: string): Promise<LocaleTranslationFiles> {
		// Most packages ship no translations. One check for each package prevents a read for each
		// of its types.
		const languageDirs = new Map<string, string | undefined>();

		const readAll = async (kind: Kind, types: string[]) => {
			const contents = new Map<string, Record<string, unknown>>();
			// Sort, so that each main instance gets the same result.
			for (const type of types.sort()) {
				const packageFile = await this.locate(kind, type, code, languageDirs);
				if (!packageFile) continue;

				const { file, languageDir } = packageFile;
				const result = await readLocaleFile(file, languageDir, MAX_FILE_SIZE_MB);
				if (result.status === 'ok') contents.set(type, result.content);
				if (result.status === 'skipped') {
					this.logger.warn(
						`Skipped the translation file "${file}" of a node package, because ${result.reason}. n8n does not use its text.`,
						result.error === undefined ? undefined : { error: result.error },
					);
				}
			}
			return contents;
		};

		const { knownNodes, knownCredentials } = this.loadNodesAndCredentials;
		const nodes = await readAll('nodes', Object.keys(knownNodes));

		return {
			nodes: new Map([...nodes].map(([type, content]) => [type, toNodeTranslationFile(content)])),
			credentials: await readAll('credentials', Object.keys(knownCredentials)),
		};
	}

	/**
	 * Returns the path of the file of one type, or nothing if its package has no folder for the
	 * language.
	 *
	 * @param languageDirs The resolved folder of the language for each package that the caller
	 * already checked.
	 */
	private async locate(
		kind: Kind,
		type: string,
		code: string,
		languageDirs: Map<string, string | undefined>,
	): Promise<PackageFile | undefined> {
		const { knownNodes, knownCredentials } = this.loadNodesAndCredentials;
		const sourcePath = (kind === 'nodes' ? knownNodes : knownCredentials)[type]?.sourcePath;
		const translationsDir = sourcePath && this.getTranslationsDir(sourcePath);
		const name = kind === 'nodes' ? toNodeName(type) : type;
		if (!translationsDir || !isFileName(name)) return undefined;

		const dir = path.join(translationsDir, code);
		if (!languageDirs.has(dir)) {
			// A package in the custom folder can be a symlink. The resolved folder is the limit for
			// the files that n8n reads.
			languageDirs.set(dir, await realpath(dir).catch(() => undefined));
		}
		const languageDir = languageDirs.get(dir);
		if (languageDir === undefined) return undefined;

		return { file: path.join(dir, kind, name + FILE_EXTENSION), languageDir };
	}

	/**
	 * Returns the `translations` folder of the node package that holds a node or credential file.
	 * It is in the closest `dist` folder above the file:
	 *
	 *   <package>/dist/nodes/Example/Example.node.js
	 *   <package>/dist/translations/es/nodes/example.json
	 *
	 * The rule needs no package name and no `package.json`, so it is the same for a community
	 * package, a package in the custom folder, and a folder of `N8N_CUSTOM_EXTENSIONS`. A custom
	 * folder can hold more than one package, and each package has its own `dist` folder.
	 *
	 * The rule relies on the `dist` folder on purpose. The lint rule
	 * `@n8n/community-nodes/n8n-object-validation` makes each path in `n8n.nodes` and
	 * `n8n.credentials` of a node package start with `dist/`, and `n8n-node build` always writes
	 * to `dist`. So a file that is not below a `dist` folder is not a part of a node package, and
	 * n8n reads no package translations for it. An example is a `.node.js` file that an operator
	 * copies directly into the custom folder. The operator can translate such a node with a file
	 * in the locales folder.
	 *
	 * The `dist` folder must be in a folder that n8n loads nodes from: a package folder or a
	 * custom folder. A `dist` folder above it is not a part of a node package. An example is a
	 * custom folder with the path `/app/dist/custom`.
	 *
	 * @param sourcePath The absolute path of the node or credential file.
	 */
	private getTranslationsDir(sourcePath: string): string | undefined {
		const segments = path.dirname(sourcePath).split(path.sep);
		const index = segments.lastIndexOf(DIST_FOLDER);
		if (index === -1) return undefined;

		const distDir = segments.slice(0, index + 1).join(path.sep);
		const isInLoaderDirectory = this.loadNodesAndCredentials.loaderDirectories.some((directory) =>
			isSameOrInside(distDir, directory),
		);

		return isInLoaderDirectory ? path.join(distDir, TRANSLATIONS_FOLDER) : undefined;
	}
}
