import type { RarityTier } from '@kick-tracker/core';

/**
 * Kick dark visual theme tokens and 6-tier rarity color palette.
 */
export const KICK_THEME = {
  bg: '#101112',
  card: '#17181A',
  border: '#28292C',
  accent: '#53FC18',
  mutedText: '#A3A5A9',
  colors: {
    bg: '#101112',
    card: '#17181A',
    border: '#28292C',
    accent: '#53FC18',
    text: '#EDEEEF',
    textMuted: '#A3A5A9',
    danger: '#EF4444',
    warning: '#F59E0B',
    success: '#22C55E',
  },
  rarityColors: {
    common: '#A3A5A9',
    uncommon: '#22C55E',
    rare: '#3B82F6',
    epic: '#EF4444',
    legendary: '#F59E0B',
    mythic: 'linear-gradient(135deg, #EC4899, #8B5CF6, #3B82F6, #10B981, #F59E0B)',
  } satisfies Record<RarityTier, string>,
} as const;
