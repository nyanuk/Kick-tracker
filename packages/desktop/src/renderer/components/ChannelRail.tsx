import { useState } from 'react';
import type { ChannelLiveInfo } from '@kick-tracker/core';
import { formatViewers, groupByCategory } from '../channelList.js';

export interface ChannelRailProps {
  /** Every live channel the app knows about. */
  liveChannels: readonly ChannelLiveInfo[];
  /** The user's own channel list, shown first even when offline. */
  pinnedSlugs: readonly string[];
  watchedSlug: string | null;
  busy?: boolean;
  onPick: (slug: string) => void;
}

/** A steady colour per channel, so the initials are easy to tell apart. */
function initialHue(slug: string): number {
  let hash = 0;
  for (const char of slug) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return hash;
}

/** Kick-style channel list down the left of the watch screen. */
export function ChannelRail({
  liveChannels,
  pinnedSlugs,
  watchedSlug,
  busy,
  onPick,
}: ChannelRailProps) {
  const [slugInput, setSlugInput] = useState('');
  const bySlug = new Map(liveChannels.map((c) => [c.slug.toLowerCase(), c]));
  const pinned = [...new Set(pinnedSlugs.map((slug) => slug.toLowerCase()))].map(
    (slug): ChannelLiveInfo => bySlug.get(slug) ?? { slug, isLive: false },
  );
  // Live ones first, otherwise in the order the user ranked them.
  pinned.sort((a, b) => Number(b.isLive) - Number(a.isLive));
  const pinnedSet = new Set(pinned.map((c) => c.slug.toLowerCase()));
  const categories = groupByCategory(
    liveChannels.filter((c) => !pinnedSet.has(c.slug.toLowerCase())),
  );

  const row = (channel: ChannelLiveInfo) => {
    const name = channel.displayName ?? channel.slug;
    return (
      <button
        key={channel.slug}
        type="button"
        className={[
          'kd-rail-channel',
          channel.slug === watchedSlug ? 'is-active' : '',
          channel.isLive ? '' : 'is-offline',
        ]
          .filter(Boolean)
          .join(' ')}
        title={channel.isLive ? `${name} · ${channel.category ?? 'No category'}` : `${name} · offline`}
        disabled={busy}
        onClick={() => onPick(channel.slug)}
      >
        <span
          className="kd-rail-avatar"
          aria-hidden="true"
          style={{ background: `hsl(${initialHue(channel.slug)} 45% 32%)` }}
        >
          {name.slice(0, 1).toUpperCase()}
        </span>
        <span className="kd-rail-text">
          <span className="kd-rail-name">{name}</span>
          <span className="kd-muted kd-rail-sub">
            {channel.isLive ? (channel.category ?? 'No category') : 'Offline'}
          </span>
        </span>
        {channel.isLive && (
          <span className="kd-rail-viewers">{formatViewers(channel.viewerCount)}</span>
        )}
      </button>
    );
  };

  return (
    <aside className="kd-rail" aria-label="Channels">
      <form
        className="kd-rail-pick"
        onSubmit={(e) => {
          e.preventDefault();
          const slug = slugInput.trim();
          if (!slug) return;
          setSlugInput('');
          onPick(slug);
        }}
      >
        <input
          className="kd-input"
          placeholder="Watch a channel"
          aria-label="Channel name"
          value={slugInput}
          onChange={(e) => setSlugInput(e.target.value)}
        />
      </form>
      <div className="kd-rail-list">
        {pinned.length > 0 && (
          <>
            <div className="kd-rail-title">Your channels</div>
            {pinned.map(row)}
          </>
        )}
        {categories.map((group) => (
          <div key={group.category} className="kd-rail-group">
            <div className="kd-rail-title">
              <span>{group.category}</span>
              <span className="kd-muted">{formatViewers(group.viewers)}</span>
            </div>
            {group.channels.map(row)}
          </div>
        ))}
        {pinned.length === 0 && categories.length === 0 && (
          <div className="kd-muted kd-watch-note">
            Nothing live yet — channels fill in as they are scanned.
          </div>
        )}
      </div>
    </aside>
  );
}
