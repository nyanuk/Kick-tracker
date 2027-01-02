import { useEffect, useState } from 'react';
import type { ChannelInfo } from '../../shared/channelInfo.js';
import { getKickDesktopApi } from '../desktopView.js';

const REFRESH_MS = 10 * 60_000;
const RETRY_MS = 30_000;

/** What a channel shows under its stream, looked up again when it goes live. */
export function useChannelInfo(slug: string | null, isLive: boolean): ChannelInfo | null {
  const [loaded, setLoaded] = useState<{ slug: string; info: ChannelInfo } | null>(null);

  useEffect(() => {
    const api = getKickDesktopApi();
    if (!slug || !api?.channelInfo) return undefined;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = async (): Promise<void> => {
      const info = await api.channelInfo?.(slug).catch(() => null);
      if (gone) return;
      if (info) setLoaded({ slug, info });
      timer = setTimeout(() => void load(), info ? REFRESH_MS : RETRY_MS);
    };
    void load();
    return () => {
      gone = true;
      if (timer) clearTimeout(timer);
    };
  }, [slug, isLive]);

  return loaded && loaded.slug === slug ? loaded.info : null;
}

/** Text a streamer wrote, with the web addresses in it made clickable. */
function LinkedText({ text }: { text: string }) {
  return (
    <p>
      {text.split(/(https?:\/\/[^\s<>()]+)/).map((part, i) =>
        i % 2 === 1 ? (
          <a key={i} href={part} target="_blank" rel="noreferrer">
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </p>
  );
}

/** The channel's own introduction and the cards they put under the stream. */
export function ChannelAbout({ name, info }: { name: string; info: ChannelInfo }) {
  return (
    <>
      <section className="kd-about" aria-label={`About ${name}`}>
        <h2>About {name}</h2>
        {info.followers !== null && (
          <div className="kd-about-followers">
            <strong>{info.followers.toLocaleString()}</strong>{' '}
            <span className="kd-muted">{info.followers === 1 ? 'follower' : 'followers'}</span>
          </div>
        )}
        {info.bio && <LinkedText text={info.bio} />}
        {info.socials.length > 0 && (
          <div className="kd-about-socials">
            {info.socials.map((social) => (
              <a key={social.label} href={social.url} title={social.url} target="_blank" rel="noreferrer">
                {social.label}
              </a>
            ))}
          </div>
        )}
      </section>
      {info.cards.length > 0 && (
        <div className="kd-about-cards">
          {info.cards.map((card) => {
            const picture = card.imageUrl && (
              <img src={card.imageUrl} alt={card.title || card.link || ''} loading="lazy" />
            );
            return (
              <article key={card.id}>
                {card.link && picture ? (
                  <a href={card.link} title={card.link} target="_blank" rel="noreferrer">
                    {picture}
                  </a>
                ) : (
                  picture
                )}
                {(card.title || card.text || (card.link && !picture)) && (
                  <div>
                    {card.title && <h3>{card.title}</h3>}
                    {card.text && <LinkedText text={card.text} />}
                    {card.link && !picture && (
                      <a href={card.link} target="_blank" rel="noreferrer">
                        {card.link}
                      </a>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </>
  );
}
