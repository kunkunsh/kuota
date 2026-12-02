/**
 * Standalone stand-in for `@kunkunsh/api/frame`. vite.config.ts aliases the specifier here
 * when kuota is built without the Kunkun SDK (no host bridge). Consumers feature-detect
 * `connectHost` and `events`, so both being undefined means "no host".
 */
export const connectHost: undefined = undefined;
export const events: undefined = undefined;
