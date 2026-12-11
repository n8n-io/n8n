export interface PackageReader {
	readManifest(): Promise<unknown>;
	readFile(path: string): Promise<Buffer>;
	listEntries(): Promise<string[]>;
}
