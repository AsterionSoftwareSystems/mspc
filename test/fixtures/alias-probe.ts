// Imports through the renderer's `@/` alias ON PURPOSE, so a test loading this
// file through test/load-ts.cjs proves the loader resolves `@/` (t-437).
export { osVariant, holdKeyVariant } from '@/i18n/platformCopy';
