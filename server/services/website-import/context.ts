import { AsyncLocalStorage } from 'node:async_hooks';
const referenceOnly = new AsyncLocalStorage<boolean>();
export const withWebsiteReferencesOnly = <T>(work: () => T): T => referenceOnly.run(true, work);
export const websiteReferencesOnly = () => referenceOnly.getStore() === true;
