import type { ChannelLiveInfo } from '@kick-tracker/core';

export function formatViewers(count: number | null | undefined): string {
  if (typeof count !== 'number' || !Number.isFinite(count)) return '—';
  return count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count);
}

export interface CategoryGroup {
  category: string;
  channels: ChannelLiveInfo[];
  viewers: number;
}

/**
 * Group the live channels we know about by what they are streaming.
 *
 * Busiest category first, and busiest channel first inside each, so the list
 * reads the way a browse page does rather than in lookup order.
 */
export function groupByCategory(channels: readonly ChannelLiveInfo[]): CategoryGroup[] {
  const groups = new Map<string, ChannelLiveInfo[]>();
  for (const channel of channels) {
    const key = channel.category?.trim() || 'Uncategorised';
    const list = groups.get(key);
    if (list) list.push(channel);
    else groups.set(key, [channel]);
  }
  return [...groups.entries()]
    .map(([category, list]) => ({
      category,
      channels: list.slice().sort((a, b) => (b.viewerCount ?? 0) - (a.viewerCount ?? 0)),
      viewers: list.reduce((sum, c) => sum + (c.viewerCount ?? 0), 0),
    }))
    .sort((a, b) => b.viewers - a.viewers || a.category.localeCompare(b.category));
}
