import type { RarityTier } from '@kick-tracker/core';

/**
 * Kick dark visual theme tokens and 6-tier rarity color palette.
 */
export const KICK_THEME = {
  bg: '#0B0E0F',
  card: '#14171A',
  border: '#24292E',
  accent: '#53FC18',
  mutedText: '#9CA3AF',
  colors: {
    bg: '#0B0E0F',
    card: '#14171A',
    border: '#24292E',
    accent: '#53FC18',
    text: '#F9FAFB',
    textMuted: '#9CA3AF',
    danger: '#EF4444',
    warning: '#F59E0B',
    success: '#22C55E',
  },
  rarityColors: {
    common: '#9CA3AF',
    uncommon: '#22C55E',
    rare: '#3B82F6',
    epic: '#EF4444',
    legendary: '#F59E0B',
    mythic: 'linear-gradient(135deg, #EC4899, #8B5CF6, #3B82F6, #10B981, #F59E0B)',
  } satisfies Record<RarityTier, string>,
} as const;
