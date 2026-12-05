/**
 * Identity and on-disk naming for the Kick accounts the app can farm in parallel.
 *
 * Account `a1` keeps every legacy path untouched (`persist:kick`, `state.json`,
 * `kick-cookies.vault`) so an existing install upgrades in place; every further
 * account gets its own suffixed partition, state file and cookie vault.
 */

export const PRIMARY_KICK_ACCOUNT_ID = 'a1';
export const SECONDARY_KICK_ACCOUNT_ID = 'a2';

export type KickAccountId = typeof PRIMARY_KICK_ACCOUNT_ID | typeof SECONDARY_KICK_ACCOUNT_ID;

export const KICK_ACCOUNT_IDS: readonly KickAccountId[] = [
  PRIMARY_KICK_ACCOUNT_ID,
  SECONDARY_KICK_ACCOUNT_ID,
];

export function isKickAccountId(value: unknown): value is KickAccountId {
  return value === PRIMARY_KICK_ACCOUNT_ID || value === SECONDARY_KICK_ACCOUNT_ID;
}

export function normalizeKickAccountId(value: unknown): KickAccountId {
  return isKickAccountId(value) ? value : PRIMARY_KICK_ACCOUNT_ID;
}

/** Electron session partition; `a1` stays on the original `persist:kick`. */
export function kickPartitionForAccount(accountId: KickAccountId): string {
  return accountId === PRIMARY_KICK_ACCOUNT_ID ? 'persist:kick' : `persist:kick-${accountId}`;
}

/** AppState file name inside the user data dir. */
export function stateFileNameForAccount(accountId: KickAccountId): string {
  return accountId === PRIMARY_KICK_ACCOUNT_ID ? 'state.json' : `state.${accountId}.json`;
}

/** Encrypted cookie vault file name inside the user data dir. */
export function cookieVaultFileNameForAccount(accountId: KickAccountId): string {
  return accountId === PRIMARY_KICK_ACCOUNT_ID
    ? 'kick-cookies.vault'
    : `kick-cookies.${accountId}.vault`;
}

/** Fallback label shown before the account reports its Kick username. */
export function defaultKickAccountLabel(accountId: KickAccountId): string {
  return accountId === PRIMARY_KICK_ACCOUNT_ID ? 'Account 1' : 'Account 2';
}
