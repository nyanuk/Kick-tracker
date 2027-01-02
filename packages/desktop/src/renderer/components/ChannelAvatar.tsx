import { useState } from 'react';

/** A steady colour per channel, so the initials are easy to tell apart. */
function initialHue(slug: string): number {
  let hash = 0;
  for (const char of slug) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return hash;
}

/** The channel's own picture, or its initial until that has loaded. */
export function ChannelAvatar({
  slug,
  name,
  url,
}: {
  slug: string;
  name: string;
  url?: string | null;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  return (
    <span
      className="kd-rail-avatar"
      aria-hidden="true"
      style={{ background: `hsl(${initialHue(slug)} 45% 32%)` }}
    >
      {name.slice(0, 1).toUpperCase()}
      {url && url !== failedUrl && (
        <img src={url} alt="" decoding="async" onError={() => setFailedUrl(url)} />
      )}
    </span>
  );
}
