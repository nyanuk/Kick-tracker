import { useRef, useState, type FormEvent } from 'react';
import type { ChatModRequest, ChatModResult } from '../../shared/chatMod.js';
import { MAX_REWARD_TEXT, newClaimId, type ChannelReward } from '../../shared/chatRewards.js';
import { Icon } from '../components/Icon.js';

export interface RewardsPanelProps {
  rewards: readonly ChannelReward[];
  points: number | null;
  ask: (request: ChatModRequest) => Promise<ChatModResult>;
  onClaimed: (reward: ChannelReward) => void;
  onClose: () => void;
}

const count = (value: number): string => value.toLocaleString();

/** Claiming takes two steps, since spent points do not come back. */
export function RewardsPanel({ rewards, points, ask, onClaimed, onClose }: RewardsPanelProps) {
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Kept until a claim goes through, so a retry cannot pay twice. */
  const claimId = useRef('');
  const picked = rewards.find((reward) => reward.id === pickedId) ?? null;
  const missing = picked && points !== null ? Math.max(0, picked.cost - points) : 0;

  const pick = (reward: ChannelReward | null): void => {
    setPickedId(reward?.id ?? null);
    setMessage('');
    setError(null);
    claimId.current = newClaimId();
  };

  const claim = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!picked || busy) return;
    setBusy(true);
    setError(null);
    const res = await ask({
      type: 'claimReward',
      rewardId: picked.id,
      claimId: claimId.current,
      ...(picked.needsText ? { message: message.trim() } : {}),
    });
    setBusy(false);
    if (res.ok) onClaimed(picked);
    else setError(res.error ?? 'Could not claim this reward');
  };

  return (
    <section
      className="kd-rewards"
      aria-label="Rewards"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        if (picked) pick(null);
        else onClose();
      }}
    >
      <header>
        {picked && (
          <button type="button" className="kd-icon-btn" aria-label="Back to rewards" onClick={() => pick(null)}>
            <Icon name="left" />
          </button>
        )}
        <strong>{picked ? picked.title : 'Rewards'}</strong>
        <button type="button" className="kd-icon-btn" aria-label="Close rewards" onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      {picked ? (
        <form onSubmit={(e) => void claim(e)}>
          {picked.description && <p>{picked.description}</p>}
          {picked.needsText && (
            <label>
              <span>{picked.prompt || 'Your message'}</span>
              <input
                className="kd-input"
                autoFocus
                maxLength={MAX_REWARD_TEXT}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
              />
            </label>
          )}
          {error && (
            <div className="kd-alert" role="alert">
              {error}
            </div>
          )}
          <button
            type="submit"
            className="kd-btn"
            disabled={
              busy || missing > 0 || picked.paused || (picked.needsText && message.trim() === '')
            }
          >
            {picked.paused
              ? 'Not available right now'
              : missing > 0
                ? `${count(missing)} more points needed`
                : busy
                  ? 'Claiming…'
                  : `Claim for ${count(picked.cost)} points`}
          </button>
        </form>
      ) : (
        <ul>
          {rewards.map((reward) => (
            <li key={reward.id}>
              <button
                type="button"
                className={
                  reward.paused || (points !== null && points < reward.cost) ? 'is-locked' : undefined
                }
                onClick={() => pick(reward)}
              >
                <i style={{ background: reward.color ?? '#A3A5A9' }} />
                <span>{reward.title}</span>
                <span className="kd-muted">{reward.paused ? 'Paused' : count(reward.cost)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
