import { Logger } from '@n8n/backend-common';
import { DatabaseConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import { readFileSync, watch, type FSWatcher } from 'node:fs';
import { dirname } from 'node:path';
import { createSecureContext, type TlsOptions } from 'node:tls';

type TlsPart = 'ca' | 'cert' | 'key';

type TlsMaterial = Record<TlsPart, string | undefined>;

const ENV_NAMES: Record<TlsPart, string> = {
	ca: 'DB_POSTGRESDB_SSL_CA',
	cert: 'DB_POSTGRESDB_SSL_CERT',
	key: 'DB_POSTGRESDB_SSL_KEY',
};

const PARTS: TlsPart[] = ['ca', 'cert', 'key'];

/** PEM content always contains this marker; a file path never does. */
const PEM_MARKER = '-----BEGIN';

/** Waits for the other files of an update before reloading, so it reads them together. */
const RELOAD_DEBOUNCE_MS = 1000;

/**
 * Owns the `ssl` options of the Postgres connection: one object shared by every
 * `getOptions()` call, which `pg` copies at each new TLS handshake.
 *
 * `DB_POSTGRESDB_SSL_{CA,CERT,KEY}` hold PEM content or, as documented, a file
 * path. A path is read at start and watched, and a valid change is written
 * into that shared object, so new connections use it without a restart. Open
 * connections keep the material they started with until
 * `DB_POSTGRESDB_MAX_CONNECTION_LIFETIME_MS` recycles them; with `0` pooled
 * connections are never recycled. PEM content, also through `_FILE`, is used
 * as given and not watched.
 *
 * Watches the directories, not the files: Kubernetes updates a mounted Secret
 * by swapping a `..data` symlink, and a watch on the file misses that. Files
 * that are not valid, for example half written, keep the current material.
 * A Kubernetes `subPath` mount never receives Secret updates; mount the Secret
 * as a directory.
 */
@Service()
export class PostgresTls {
	/** Delay between the last file change and the reload. */
	debounceMs = RELOAD_DEBOUNCE_MS;

	private options: TlsOptions | boolean | undefined;

	private applied: TlsMaterial | undefined;

	private watchedFiles: Partial<Record<TlsPart, string>> = {};

	private watchers: FSWatcher[] = [];

	private timer: NodeJS.Timeout | undefined;

	private closed = false;

	constructor(
		private readonly config: DatabaseConfig,
		private readonly logger: Logger,
	) {}

	/**
	 * The `ssl` value for Postgres. The first call reads the config and the
	 * files and starts watching them. Throws when a file is not usable.
	 */
	get ssl(): TlsOptions | boolean {
		this.options ??= this.open();
		return this.options;
	}

	/** Stops watching the files. `resume()` starts the watch again. */
	close(): void {
		this.stopWatching();
		this.closed = true;
	}

	/**
	 * Watches the files again after `close()`, for example when the connection
	 * is initialized again. Applies a change made while closed.
	 */
	resume(): void {
		if (!this.closed) return;
		this.closed = false;
		if (this.applied && typeof this.options === 'object') this.watch(this.options);
	}

	private stopWatching(): void {
		clearTimeout(this.timer);
		for (const watcher of this.watchers) watcher.close();
		this.watchers = [];
	}

	private open(): TlsOptions | boolean {
		const sslConfig = this.config.postgresdb.ssl;
		const { ca, cert, key, rejectUnauthorized } = sslConfig;

		if (ca === '' && cert === '' && key === '' && rejectUnauthorized) return sslConfig.enabled;

		for (const part of PARTS) {
			const value = sslConfig[part];
			if (value && !value.includes(PEM_MARKER)) this.watchedFiles[part] = value;
		}

		let material: TlsMaterial = {
			ca: ca || undefined,
			cert: cert || undefined,
			key: key || undefined,
		};
		if (Object.keys(this.watchedFiles).length > 0) {
			try {
				material = this.load(material);
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				throw new UserError(`Cannot use the Postgres TLS files. ${reason}`, { cause: error });
			}
		}

		const ssl: TlsOptions = { ...material, rejectUnauthorized };

		if (Object.keys(this.watchedFiles).length > 0) {
			this.applied = material;
			this.watch(ssl);
		}

		return ssl;
	}

	private watch(ssl: TlsOptions): void {
		const directories = new Set(Object.values(this.watchedFiles).map((file) => dirname(file)));
		try {
			for (const directory of directories) {
				// Not persistent, so the watch alone does not keep the process running.
				const watcher = watch(directory, { persistent: false }, () => {
					clearTimeout(this.timer);
					this.timer = setTimeout(() => this.reload(ssl), this.debounceMs).unref();
				}).on('error', (error) => {
					this.logger.error('Stopped watching the Postgres TLS files', { directory, error });
				});
				this.watchers.push(watcher);
			}
		} catch (error) {
			this.stopWatching();
			this.logger.warn(
				'Cannot watch the Postgres TLS files for changes. Restart n8n to apply new files.',
				{ directories: [...directories], error },
			);
			return;
		}

		this.logger.debug('Watching the Postgres TLS files for changes', {
			files: Object.values(this.watchedFiles),
		});
		this.reload(ssl);
	}

	private reload(ssl: TlsOptions): void {
		const applied = this.applied;
		if (!applied) return;

		let next: TlsMaterial;
		try {
			next = this.load(applied);
		} catch (error) {
			this.logger.error(
				'The Postgres TLS files changed but are not valid. Keeping the current TLS material.',
				{ error },
			);
			return;
		}

		const changed = (Object.keys(next) as TlsPart[]).filter((part) => next[part] !== applied[part]);
		if (changed.length === 0) return;

		// Assign, do not replace: `pg` holds this object and redefines `key` as non-enumerable.
		for (const part of changed) ssl[part] = next[part] || undefined;
		this.applied = next;

		this.logger.info('Reloaded the Postgres TLS files', {
			changed: changed.map((part) => ENV_NAMES[part]),
		});
	}

	/** Reads every watched file together and validates the result. Throws when it is not usable. */
	private load(current: TlsMaterial): TlsMaterial {
		const next = { ...current };
		for (const [part, filePath] of Object.entries(this.watchedFiles) as Array<[TlsPart, string]>) {
			next[part] = this.read(part, filePath);
		}

		const { ca, cert, key } = next;
		if (this.watchedFiles.ca) {
			// Parses the first certificate and throws if there is none, which
			// `createSecureContext` does not check. It does not verify the certificate itself.
			this.check('ca', () => new X509Certificate(ca ?? ''));
			this.check('ca', () => createSecureContext({ ca }));
		}
		if (this.watchedFiles.cert || this.watchedFiles.key) {
			if (!cert || !key) {
				const part = this.watchedFiles.cert ? 'cert' : 'key';
				this.check(part, () => {
					throw new Error('A client certificate and key are both required');
				});
			}
			if (cert) this.check('cert', () => new X509Certificate(cert));
			if (key) this.check('key', () => createPrivateKey(key));
			// Throws when the certificate and the key do not form a pair.
			this.check(this.watchedFiles.key ? 'key' : 'cert', () => createSecureContext({ cert, key }));
		}

		return next;
	}

	private read(part: TlsPart, filePath: string): string {
		const content = this.check(part, () => readFileSync(filePath, 'utf8').trim());
		if (!content) throw new Error(`${ENV_NAMES[part]}: ${filePath} is empty`);
		return content;
	}

	/** Runs a check and names the variable and its file in the error. */
	private check<T>(part: TlsPart, run: () => T): T {
		try {
			return run();
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			const filePath = this.watchedFiles[part];
			throw new Error(`${ENV_NAMES[part]}${filePath ? `: ${filePath}` : ''}: ${reason}`);
		}
	}
}
