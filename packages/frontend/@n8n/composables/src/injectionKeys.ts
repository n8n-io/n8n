import type { InjectionKey, Ref } from 'vue';

/**
 * Injection key for an optional pop-out window. Consumers `provide` it from the
 * host that owns the detached window; `useClipboard` reads it so a copy issued
 * inside the pop-out targets that window's `navigator.clipboard`.
 */
export const PopOutWindowKey: InjectionKey<Ref<Window | undefined>> = Symbol('PopOutWindow');

/**
 * Hosts that reuse the node parameter form outside the node editor provide
 * `true` so `options` controls render `N8nSelect2`. The node editor does not
 * provide this and keeps the legacy select. Collection and fixed-collection
 * "add" controls, and credential-type controls, always render `N8nSelect2`.
 */
export const ParameterSelectV2Key: InjectionKey<boolean> = Symbol('ParameterSelectV2');
