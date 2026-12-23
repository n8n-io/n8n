// @ts-check
// Loaded into n8n through NODE_OPTIONS as a data URL, so it can use Node built-ins only.
// Hook points come from the FAULT_HARNESS_HOOKS env var (JSON list); see README.md for the format.
(() => {
	const fs = process.getBuiltinModule('node:fs');
	const path = process.getBuiltinModule('node:path');
	const Module = /** @type {any} */ (process.getBuiltinModule('node:module'));
	const { AsyncLocalStorage } = process.getBuiltinModule('node:async_hooks');

	const CONTROL_DIR = process.env.FAULT_HARNESS_HOOK_DIR || '/tmp/fault-harness-hooks';
	const POLL_MS = Number(process.env.FAULT_HARNESS_HOOK_POLL_MS || 10);
	const MAX_PAUSE_MS = Number(process.env.FAULT_HARNESS_HOOK_MAX_PAUSE_MS || 120000);
	const TAG = '[fault-harness]';

	/**
	 * @typedef {{ file: string, target: string, method: string }} MethodRef
	 * @typedef {MethodRef & {
	 *   point: string, kind?: string, arm?: string, once?: boolean, scope?: MethodRef,
	 *   where?: Array<{ path: string, equals?: unknown, truthy?: boolean }>,
	 *   detail?: Record<string, string>, phase?: string, returns?: unknown,
	 *   preserve?: string[], roles?: string[], lazy?: boolean, optional?: boolean,
	 *   values?: Record<string, unknown>, installed?: boolean
	 * }} Hook
	 * @typedef {{ args: unknown[], this: unknown, scope?: any, result?: unknown }} Context
	 */

	let seq = 0;

	/** `seq` keeps lines logged in the same millisecond distinct. @param {string} event @param {string} point @param {unknown} [detail] */
	const log = (event, point, detail) =>
		process.stdout.write(
			`${TAG} ${new Date().toISOString()} pid=${process.pid} seq=${++seq} ${event} ${point}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}\n`,
		);

	/** @type {Hook[]} */
	let hooks = [];
	try {
		hooks = JSON.parse(process.env.FAULT_HARNESS_HOOKS || '[]');
	} catch (error) {
		log('invalid', 'FAULT_HARNESS_HOOKS', { reason: /** @type {Error} */ (error).message });
	}

	fs.mkdirSync(CONTROL_DIR, { recursive: true });

	/** @param {string} point @param {string} kind */
	const file = (point, kind) => path.join(CONTROL_DIR, `${point}.${kind}`);
	const delay = async (/** @type {number} */ ms) => await new Promise((r) => setTimeout(r, ms));

	/** @param {any} root @param {string} dotted */
	function get(root, dotted) {
		let value = root;
		for (const key of dotted.split('.')) {
			if (value === null || value === undefined) return undefined;
			value = value[key];
		}
		return value;
	}

	/** @param {unknown} value */
	function plain(value) {
		if (value === null || value === undefined) return value;
		if (['string', 'number', 'boolean'].includes(typeof value)) return value;
		if (typeof value === 'bigint') return String(value);
		try {
			const text = JSON.stringify(value);
			return text === undefined ? undefined : JSON.parse(text);
		} catch {
			return '[unserialisable]';
		}
	}

	/** @param {Hook} hook @param {Context} ctx */
	function details(hook, ctx) {
		/** @type {Record<string, unknown>} */
		const out = {};
		for (const [key, dotted] of Object.entries(hook.detail || {})) {
			try {
				out[key] = plain(get(ctx, dotted));
			} catch {
				out[key] = '[unreadable]';
			}
		}
		return out;
	}

	/** A `where` path that throws counts as no match, so the n8n call still runs. @param {Hook} hook @param {Context} ctx */
	function matches(hook, ctx) {
		try {
			return (hook.where || []).every((rule) => {
				const value = get(ctx, rule.path);
				return 'equals' in rule ? value === rule.equals : Boolean(value) === rule.truthy;
			});
		} catch (error) {
			log('error', hook.point, { reason: String(/** @type {any} */ (error)?.message ?? error) });
			return false;
		}
	}

	const isArmed = (/** @type {Hook} */ hook) =>
		hook.arm === 'always' || fs.existsSync(file(hook.point, 'arm'));

	/** @param {Hook} hook */
	function consumeArm(hook) {
		if (hook.arm === 'always' || !hook.once) return true;
		try {
			fs.unlinkSync(file(hook.point, 'arm'));
			return true;
		} catch {
			return false;
		}
	}

	/** Release files of a point: `<point>.release`, or `<point>.release.<id>` so that releases written close together stay separate. @param {string} point */
	function releases(point) {
		const name = `${point}.release`;
		try {
			return fs.readdirSync(CONTROL_DIR).filter((f) => f === name || f.startsWith(`${name}.`));
		} catch {
			return [];
		}
	}

	/** Claims one release; unlink succeeds for one caller only, so each release frees one call. @param {string} point */
	function takeRelease(point) {
		for (const name of releases(point)) {
			try {
				fs.unlinkSync(path.join(CONTROL_DIR, name));
				return true;
			} catch {}
		}
		return false;
	}

	/** @param {Hook} hook @param {number} hitAt */
	async function waitRelease(hook, hitAt) {
		while (!takeRelease(hook.point)) {
			if (Date.now() - hitAt > MAX_PAUSE_MS) {
				log('timeout', hook.point, { afterMs: MAX_PAUSE_MS });
				return;
			}
			await delay(POLL_MS);
		}
		log('release', hook.point, { pausedMs: Date.now() - hitAt });
	}

	/** @param {Hook} hook @param {Context} ctx */
	function hit(hook, ctx) {
		const hitAt = Date.now();
		log('hit', hook.point, details(hook, ctx));
		return hitAt;
	}

	/** @type {Map<string, number>} */
	const pausedCalls = new Map();

	/** Clears a release left while no call was paused, so only a release written after a hit can free a call. @param {Hook} hook @param {Context} ctx */
	async function pause(hook, ctx) {
		const paused = pausedCalls.get(hook.point) ?? 0;
		if (paused === 0)
			for (const name of releases(hook.point))
				fs.rmSync(path.join(CONTROL_DIR, name), { force: true });
		pausedCalls.set(hook.point, paused + 1);
		try {
			return await waitRelease(hook, hit(hook, ctx));
		} finally {
			pausedCalls.set(hook.point, (pausedCalls.get(hook.point) ?? 1) - 1);
		}
	}

	/** @type {Map<string, MethodRef & { storage: InstanceType<typeof AsyncLocalStorage>, installed?: boolean }>} */
	const scopes = new Map();
	const scopeKey = (/** @type {MethodRef} */ scope) =>
		`${scope.file}#${scope.target}#${scope.method}`;

	for (const hook of hooks) {
		hook.kind = hook.kind || 'pause';
		hook.arm = hook.arm || (hook.kind === 'observe' ? 'always' : 'file');
		hook.once = hook.once ?? hook.kind !== 'drop';
		if (hook.scope && !scopes.has(scopeKey(hook.scope))) {
			scopes.set(scopeKey(hook.scope), { ...hook.scope, storage: new AsyncLocalStorage() });
		}
	}

	/** Checks what can be known before the call: argument conditions, scope and arm. @param {Hook} hook @param {Context} ctx */
	function mayFire(hook, ctx) {
		const early = (hook.where || []).filter(
			(rule) => rule.path !== 'result' && !rule.path.startsWith('result.'),
		);
		if (!matches({ ...hook, where: early }, ctx)) return false;
		if (hook.scope && (!ctx.scope || ctx.scope.fired.has(hook.point))) return false;
		return isArmed(hook);
	}

	/** @param {Hook} hook @param {Context} ctx */
	function shouldFire(hook, ctx) {
		if (!matches(hook, ctx)) return false;
		if (hook.scope && (!ctx.scope || ctx.scope.fired.has(hook.point))) return false;
		if (!isArmed(hook) || !consumeArm(hook)) return false;
		if (hook.scope) ctx.scope.fired.add(hook.point);
		return true;
	}

	/** @param {Hook} hook @param {Function} original */
	function wrap(hook, original) {
		const scope = hook.scope && scopes.get(scopeKey(hook.scope));
		/** @this {any} @param {unknown[]} args */
		return function (...args) {
			/** @type {Context} */
			const ctx = { args, this: this, scope: scope ? scope.storage.getStore() : undefined };
			if (hook.kind === 'observe') {
				if (hook.scope && !ctx.scope) return original.apply(this, args);
				if (hook.phase !== 'after') {
					if (shouldFire(hook, ctx)) hit(hook, ctx);
					return original.apply(this, args);
				}
				const result = original.apply(this, args);
				Promise.resolve(result).then(
					(value) => {
						const after = { ...ctx, result: value };
						if (shouldFire(hook, after)) hit(hook, after);
					},
					() => {},
				);
				return result;
			}
			if (hook.kind === 'fault' && hook.phase !== 'before') {
				if (!mayFire(hook, ctx)) return original.apply(this, args);
				const result = original.apply(this, args);
				/** @type {any} */
				const failed = Promise.resolve(result).then((value) => {
					const after = { ...ctx, result: value };
					if (!shouldFire(hook, after)) return value;
					hit(hook, after);
					throw new Error(`fault-harness fault at ${hook.point}`);
				});
				for (const prop of hook.preserve || []) {
					if (typeof result?.[prop] === 'function') failed[prop] = result[prop].bind(result);
				}
				return failed;
			}
			if (hook.phase === 'after') {
				const result = original.apply(this, args);
				const settle = (/** @type {unknown} */ value) => {
					const after = { ...ctx, result: value };
					if (!shouldFire(hook, after)) return value;
					return pause(hook, after).then(() => value);
				};
				return typeof result?.then === 'function' ? result.then(settle) : settle(result);
			}
			if (!shouldFire(hook, ctx)) return original.apply(this, args);
			if (hook.kind === 'drop') {
				hit(hook, ctx);
				return Promise.resolve(hook.returns);
			}
			if (hook.kind === 'fault') {
				hit(hook, ctx);
				return Promise.reject(new Error(`fault-harness fault at ${hook.point}`));
			}
			return pause(hook, ctx).then(() => original.apply(this, args));
		};
	}

	/** @param {any} exports @param {string} target */
	function ownerOf(exports, target) {
		try {
			return target ? get(exports, target) : exports;
		} catch {
			return undefined;
		}
	}

	/** Returns false when the method is absent or read-only, such as a getter export. @param {any} owner @param {string} method @param {(original: Function) => Function} wrapper */
	function patch(owner, method, wrapper) {
		try {
			if (typeof owner[method] !== 'function') return false;
			owner[method] = wrapper(owner[method]);
			return true;
		} catch {
			return false;
		}
	}

	/** Writes the values onto `owner` and returns the keys that are not writable data properties of it. @param {any} owner @param {Record<string, unknown>} values */
	function assign(owner, values) {
		if (owner === null || owner === undefined) return Object.keys(values);
		const unwritable = Object.keys(values).filter((key) => {
			const property = Object.getOwnPropertyDescriptor(owner, key);
			return !property || !('value' in property) || !property.writable;
		});
		if (unwritable.length === 0) Object.assign(owner, values);
		return unwritable;
	}

	/** @param {{ storage: InstanceType<typeof AsyncLocalStorage> }} scope */
	function scopeWrapper(scope) {
		return (/** @type {Function} */ original) =>
			/** @this {any} @param {unknown[]} args */
			function (...args) {
				return scope.storage.run({ args, this: this, fired: new Set() }, () =>
					original.apply(this, args),
				);
			};
	}

	/** @param {string} filename @param {string} suffix */
	const matchesFile = (filename, suffix) =>
		filename
			.split(path.sep)
			.join('/')
			.endsWith(`/${suffix.replace(/^\/+/, '')}`);

	/** @param {{ exports: any }} module @param {string} filename */
	function onLoad(module, filename) {
		for (const [key, scope] of scopes) {
			if (scope.installed || !matchesFile(filename, scope.file)) continue;
			const owner = ownerOf(module.exports, scope.target);
			scope.installed = patch(owner, scope.method, scopeWrapper(scope));
			const name = `${scope.target || 'exports'}.${scope.method}`;
			if (scope.installed) {
				log('scope-installed', name);
				continue;
			}
			for (const hook of hooks) {
				if (hook.scope && scopeKey(hook.scope) === key) log('missing', hook.point, { scope: name });
			}
		}
		for (const hook of hooks) {
			if (hook.installed || !matchesFile(filename, hook.file)) continue;
			const owner = ownerOf(module.exports, hook.target);
			if (hook.kind === 'set') {
				const unwritable = assign(owner, hook.values || {});
				hook.installed = unwritable.length === 0;
				log(hook.installed ? 'installed' : 'missing', hook.point, {
					file: hook.file,
					target: hook.target,
					...(hook.installed ? { values: hook.values } : { keys: unwritable }),
				});
				continue;
			}
			hook.installed = patch(owner, hook.method, (original) => wrap(hook, original));
			log(hook.installed ? 'installed' : 'missing', hook.point, {
				file: hook.file,
				target: hook.target,
				method: hook.method,
			});
		}
	}

	const loadJs = Module._extensions['.js'];
	Module._extensions['.js'] = function (/** @type {any} */ module, /** @type {string} */ filename) {
		loadJs.call(this, module, filename);
		if (hooks.length) onLoad(module, filename);
	};

	log('declared', hooks.map((h) => h.point).join(',') || '-', {
		argv: process.argv.slice(2).join(' '),
	});
})();
