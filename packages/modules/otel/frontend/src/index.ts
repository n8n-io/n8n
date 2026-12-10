// The module's public entry for consumers. The shell imports the descriptor from
// `./otel.module` instead, so the boot chunk does not pull in this entry. Export
// here anything else the shell (or a test) needs: deep paths into `src/` are not
// part of the contract.
export { OtelModule } from './otel.module';
