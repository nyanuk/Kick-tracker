import { useEffect, useState } from 'react';
import {
  formatMinutes,
  type ChatModRequest,
  type ChatModResult,
  type ChatUserInfo,
} from '../../shared/chatMod.js';
import type { ChatLine } from '../../shared/chat.js';
import { Icon } from '../components/Icon.js';
import { chatTime } from './chatTime.js';

export interface UserCardProps {
  username: string;
  /** Their lines still on screen, for when Kick's own history is not available. */
  lines: readonly ChatLine[];
  canModerate: boolean;
  timeoutMinutes: readonly number[];
  /** Goes up after every action, so the card shows the new state. */
  revision: number;
  ask: (request: ChatModRequest) => Promise<ChatModResult>;
  onAction: (request: ChatModRequest) => void;
  onClose: () => void;
}

const date = (iso: string): string => {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? 'unknown' : at.toLocaleDateString();
};

type Message = { id: string; at: number; text: string };

export function UserCard({
  username,
  lines,
  canModerate,
  timeoutMinutes,
  revision,
  ask,
  onAction,
  onClose,
}: UserCardProps) {
  const [user, setUser] = useState<ChatUserInfo | null>(null);
  const [history, setHistory] = useState<Message[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  useEffect(() => {
    let gone = false;
    void (async () => {
      const res = await ask({ type: 'user', username });
      if (gone) return;
      setError(res.ok ? null : (res.error ?? 'Could not load this user'));
      if (!res.user) return;
      setUser(res.user);
      if (!canModerate || res.user.id === null) return;
      const messages = await ask({ type: 'userMessages', userId: res.user.id });
      if (!gone && messages.messages) setHistory(messages.messages);
    })();
    return () => {
      gone = true;
    };
  }, [ask, username, canModerate, revision]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const messages: Message[] = [...(history ?? lines)].sort((a, b) => b.at - a.at).slice(0, 50);
  const withReason = reason.trim() ? { reason: reason.trim() } : {};

  return (
    <section className="kd-user-card" aria-label={`${username} details`}>
      <header>
        {user?.avatarUrl && <img src={user.avatarUrl} alt="" />}
        <div>
          <strong>{user?.username ?? username}</strong>
          {user?.ban && (
            <div className="kd-user-banned">
              {user.ban.permanent || !user.ban.expiresAt
                ? 'Banned'
                : `Timed out until ${new Date(user.ban.expiresAt).toLocaleString()}`}
            </div>
          )}
        </div>
        <button type="button" className="kd-icon-btn" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      {error && <div className="kd-alert">{error}</div>}
      {user && (
        <dl>
          {user.createdAt && (
            <div>
              <dt>Joined Kick</dt>
              <dd>{date(user.createdAt)}</dd>
            </div>
          )}
          <div>
            <dt>Following since</dt>
            <dd>{user.followingSince ? date(user.followingSince) : 'Not following'}</dd>
          </div>
          <div>
            <dt>Subscribed</dt>
            <dd>
              {user.subscribedMonths > 0
                ? `${user.subscribedMonths} ${user.subscribedMonths === 1 ? 'month' : 'months'}`
                : 'No'}
            </dd>
          </div>
        </dl>
      )}
      {canModerate && !user?.isOwner && (
        <div className="kd-user-actions">
          <input
            className="kd-input"
            placeholder="Reason (optional)"
            aria-label="Reason"
            maxLength={100}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <div>
            {timeoutMinutes.map((minutes) => (
              <button
                key={minutes}
                type="button"
                className="kd-btn kd-btn-sm"
                title={`Time out for ${formatMinutes(minutes)}`}
                onClick={() => onAction({ type: 'timeout', username, minutes, ...withReason })}
              >
                {formatMinutes(minutes)}
              </button>
            ))}
            <button
              type="button"
              className="kd-btn kd-btn-sm kd-btn-danger"
              onClick={() => onAction({ type: 'ban', username, ...withReason })}
            >
              Ban
            </button>
            {user?.ban && (
              <button
                type="button"
                className="kd-btn kd-btn-sm"
                onClick={() => onAction({ type: 'unban', username })}
              >
                Unban
              </button>
            )}
          </div>
        </div>
      )}
      <div className="kd-user-messages">
        {messages.length === 0 ? (
          <span className="kd-muted">No recent messages</span>
        ) : (
          messages.map((m) => (
            <div key={m.id}>
              <span className="kd-muted kd-chat-time">{chatTime(m.at)}</span>
              {m.text.replace(/\[emote:\d+:([^\]]*)\]/g, '$1')}
            </div>
          ))
        )}
      </div>
    </section>
  );
}
