import { useState, type SyntheticEvent } from 'react';
import type { ChannelLiveInfo } from '@kick-tracker/core';
import { livePictureUrl, type ChannelPicture } from '../../shared/channelPictures.js';
import { formatViewers, groupByCategory } from '../channelList.js';
import { usePreloadedLivePictures } from '../useChannelPictures.js';
import { ChannelAvatar } from './ChannelAvatar.js';

export interface ChannelRailProps {
  /** Every live channel the app knows about. */
  liveChannels: readonly ChannelLiveInfo[];
  /** The user's own channel list, shown first even when offline. */
  pinnedSlugs: readonly string[];
  watchedSlug: string | null;
  pictures: Readonly<Record<string, ChannelPicture>>;
  busy?: boolean;
  onPick: (slug: string) => void;
}

/** Tall enough for a picture, a title and two lines. */
const PREVIEW_HEIGHT = 250;

/** Kick-style channel list down the left of the watch screen. */
export function ChannelRail({
  liveChannels,
  pinnedSlugs,
  watchedSlug,
  pictures,
  busy,
  onPick,
}: ChannelRailProps) {
  const [slugInput, setSlugInput] = useState('');
  const [preview, setPreview] = useState<{ slug: string; left: number; top: number } | null>(null);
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

  const inOrder = [...pinned, ...categories.flatMap((group) => group.channels)];
  const pictureTime = usePreloadedLivePictures(
    inOrder.flatMap((c) => {
      const id = c.isLive ? pictures[c.slug.toLowerCase()]?.channelId : null;
      return id ? [id] : [];
    }),
  );

  const nameOf = (channel: ChannelLiveInfo): string =>
    channel.displayName ?? pictures[channel.slug.toLowerCase()]?.displayName ?? channel.slug;

  const showPreview = (slug: string) => (event: SyntheticEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    setPreview({
      slug,
      left: box.right + 8,
      top: Math.max(8, Math.min(box.top - 8, window.innerHeight - PREVIEW_HEIGHT - 8)),
    });
  };
  const hidePreview = () => setPreview(null);
  const previewed = preview ? inOrder.find((c) => c.slug === preview.slug) : undefined;

  const row = (channel: ChannelLiveInfo) => {
    const name = nameOf(channel);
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
        aria-label={channel.isLive ? `${name}, live` : `${name}, offline`}
        onMouseEnter={showPreview(channel.slug)}
        onMouseLeave={hidePreview}
        onFocus={showPreview(channel.slug)}
        onBlur={hidePreview}
        disabled={busy}
        onClick={() => {
          hidePreview();
          onPick(channel.slug);
        }}
      >
        <ChannelAvatar
          slug={channel.slug}
          name={name}
          url={pictures[channel.slug.toLowerCase()]?.avatarUrl}
        />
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
      <div className="kd-rail-list" onScroll={hidePreview}>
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
      {preview && previewed && (
        <ChannelPreview
          channel={previewed}
          name={nameOf(previewed)}
          picture={pictures[previewed.slug.toLowerCase()]}
          nowMs={pictureTime}
          left={preview.left}
          top={preview.top}
        />
      )}
    </aside>
  );
}

/** What a channel is doing right now, next to the row you are pointing at. */
function ChannelPreview({
  channel,
  name,
  picture,
  nowMs,
  left,
  top,
}: {
  channel: ChannelLiveInfo;
  name: string;
  picture: ChannelPicture | undefined;
  nowMs: number;
  left: number;
  top: number;
}) {
  const [brokenId, setBrokenId] = useState<number | null>(null);
  const liveId = channel.isLive ? (picture?.channelId ?? null) : null;
  return (
    <div className="kd-rail-preview" role="tooltip" style={{ left, top }}>
      {liveId !== null && liveId !== brokenId && (
        <img
          key={liveId}
          className="kd-rail-preview-live"
          src={livePictureUrl(liveId, nowMs)}
          alt=""
          onError={() => setBrokenId(liveId)}
        />
      )}
      <div className="kd-rail-preview-text">
        <ChannelAvatar slug={channel.slug} name={name} url={picture?.avatarUrl} />
        <div className="kd-rail-text">
          <span className="kd-rail-name">{name}</span>
          <span className="kd-muted kd-rail-sub">
            {channel.isLive ? (channel.category ?? 'No category') : 'Offline'}
          </span>
        </div>
        {channel.isLive && (
          <span className="kd-rail-viewers">{formatViewers(channel.viewerCount)}</span>
        )}
      </div>
      {channel.isLive && channel.streamTitle && (
        <div className="kd-rail-preview-title">{channel.streamTitle}</div>
      )}
    </div>
  );
}
