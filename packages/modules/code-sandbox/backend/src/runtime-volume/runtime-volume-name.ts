import type { CodeRuntimeRef } from '../code-runtime';

/** The version in lower case, with each `+` replaced by `_`, because a volume name allows only `a-z 0-9 . _ -`. */
export function toVolumeVersion(runtimeVersion: string): string {
	return runtimeVersion.toLowerCase().replaceAll('+', '_');
}

/** The name under which the sandbox service looks for the volume of the runtime. */
export function runtimeVolumeName({ runtime, runtimeVersion }: CodeRuntimeRef): string {
	return `code-runtime-${runtime}-${toVolumeVersion(runtimeVersion)}`;
}
