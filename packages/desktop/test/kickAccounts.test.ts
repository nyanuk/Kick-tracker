import { describe, expect, it } from 'vitest';
import {
  cookieVaultFileNameForAccount,
  kickPartitionForAccount,
  normalizeKickAccountId,
  stateFileNameForAccount,
} from '../src/shared/kickAccounts.js';
import {
  createDefaultDesktopConfig,
  normalizeDesktopConfig,
  normalizeKickAccounts,
} from '../src/shared/desktopConfig.js';

describe('kick account identity', () => {
  it('keeps the primary account on the original paths so installs upgrade in place', () => {
    expect(kickPartitionForAccount('a1')).toBe('persist:kick');
    expect(stateFileNameForAccount('a1')).toBe('state.json');
    expect(cookieVaultFileNameForAccount('a1')).toBe('kick-cookies.vault');
  });

  it('gives every further account its own partition, state file and vault', () => {
    expect(kickPartitionForAccount('a2')).toBe('persist:kick-a2');
    expect(stateFileNameForAccount('a2')).toBe('state.a2.json');
    expect(cookieVaultFileNameForAccount('a2')).toBe('kick-cookies.a2.vault');
  });

  it('falls back to the primary account for unknown ids', () => {
    expect(normalizeKickAccountId('a3')).toBe('a1');
    expect(normalizeKickAccountId(undefined)).toBe('a1');
    expect(normalizeKickAccountId(7)).toBe('a1');
  });
});

describe('kick account config', () => {
  it('defaults to the primary account enabled and the second one off', () => {
    const config = createDefaultDesktopConfig();
    expect(config.kickAccounts).toEqual([
      { id: 'a1', label: 'Account 1', enabled: true },
      { id: 'a2', label: 'Account 2', enabled: false },
    ]);
    expect(config.activeKickAccountId).toBe('a1');
  });

  it('normalizes a malformed account list without ever disabling the primary slot', () => {
    expect(
      normalizeKickAccounts([
        { id: 'a1', label: '   ', enabled: false },
        { id: 'nope', label: 'Ghost', enabled: true },
        { id: 'a2', label: '  Alt  ', enabled: true },
        'garbage',
      ]),
    ).toEqual([
      { id: 'a1', label: 'Account 1', enabled: true },
      { id: 'a2', label: 'Alt', enabled: true },
    ]);

    expect(normalizeKickAccounts(null)).toEqual(createDefaultDesktopConfig().kickAccounts);
  });

  it('never leaves the dashboard pointed at a disabled account', () => {
    const pointedAtDisabled = normalizeDesktopConfig({
      activeKickAccountId: 'a2',
      kickAccounts: [
        { id: 'a1', label: 'Main', enabled: true },
        { id: 'a2', label: 'Alt', enabled: false },
      ],
    });
    expect(pointedAtDisabled.activeKickAccountId).toBe('a1');

    const pointedAtEnabled = normalizeDesktopConfig({
      activeKickAccountId: 'a2',
      kickAccounts: [
        { id: 'a1', label: 'Main', enabled: true },
        { id: 'a2', label: 'Alt', enabled: true },
      ],
    });
    expect(pointedAtEnabled.activeKickAccountId).toBe('a2');
  });

  it('clamps an over-long account label', () => {
    const [, second] = normalizeKickAccounts([
      { id: 'a2', label: 'x'.repeat(80), enabled: true },
    ]);
    expect(second.label).toHaveLength(40);
  });
});
