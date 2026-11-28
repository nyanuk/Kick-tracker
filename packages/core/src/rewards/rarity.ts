import type { RarityTier } from '../storage/schema.js';

export interface RarityMetadata {
  tier: RarityTier;
  label: string;
  colorHex: string;
  dotIndex: number;
  rank: number;
}

/**
 * Canonical Kick 6-tier rarity ordering from lowest (`common`) to highest (`mythic`).
 */
export const RARITY_ORDER: readonly RarityTier[] = [
  'common',
  'uncommon',
  'rare',
  'epic',
  'legendary',
  'mythic',
] as const;

/**
 * Visual and ranking metadata for each of the 6 Kick reward rarity tiers.
 */
export const RARITY_META: Record<RarityTier, RarityMetadata> = {
  common: {
    tier: 'common',
    label: 'Common',
    colorHex: '#9CA3AF',
    dotIndex: 0,
    rank: 0,
  },
  uncommon: {
    tier: 'uncommon',
    label: 'Uncommon',
    colorHex: '#22C55E',
    dotIndex: 1,
    rank: 1,
  },
  rare: {
    tier: 'rare',
    label: 'Rare',
    colorHex: '#3B82F6',
    dotIndex: 2,
    rank: 2,
  },
  epic: {
    tier: 'epic',
    label: 'Epic',
    colorHex: '#EF4444',
    dotIndex: 3,
    rank: 3,
  },
  legendary: {
    tier: 'legendary',
    label: 'Legendary',
    colorHex: '#F59E0B',
    dotIndex: 4,
    rank: 4,
  },
  mythic: {
    tier: 'mythic',
    label: 'Mythic',
    colorHex: 'linear-gradient(135deg, #EC4899, #8B5CF6, #3B82F6, #10B981, #F59E0B)',
    dotIndex: 5,
    rank: 5,
  },
};
