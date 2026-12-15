import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { Trans } from '@lingui/react/macro';
import { t } from '@lingui/core/macro';
import { Volume1, Volume2, VolumeX } from 'lucide-react';
import { useRemoteParticipants } from '@livekit/components-react';
import { Track } from 'livekit-client';
import { Button, Switch } from '../../components/ui';

/**
 * How loud each person is for me: set on my device only, so nobody else hears a difference.
 * It holds until I leave the meeting, also when the person reconnects with the same identity.
 */
type Listening = { level: number; muted: boolean };
const FULL: Listening = { level: 1, muted: false };

const ListenVolumeContext = createContext<{
  of: (identity: string) => Listening;
  set: (identity: string, next: Partial<Listening>) => void;
} | null>(null);

export const ListenVolumeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [levels, setLevels] = useState<Record<string, Listening>>({});
  const remote = useRemoteParticipants();

  // A participant object is new after every reconnect; LiveKit keeps the volume for tracks it subscribes later.
  // Muting also stops receiving the person's sound, which works where a page cannot set a volume (iOS).
  useEffect(() => {
    for (const participant of remote) {
      const listening = levels[participant.identity] ?? FULL;
      participant.setVolume(listening.muted ? 0 : listening.level);
      for (const publication of participant.audioTrackPublications.values()) {
        if (publication.source === Track.Source.Microphone && publication.isDesired && publication.isEnabled === listening.muted) publication.setEnabled(!listening.muted);
      }
    }
  }, [remote, levels]);

  const value = useMemo(() => ({
    of: (identity: string) => levels[identity] ?? FULL,
    set: (identity: string, next: Partial<Listening>) =>
      setLevels(current => ({ ...current, [identity]: { ...(current[identity] ?? FULL), ...next } })),
  }), [levels]);

  return <ListenVolumeContext.Provider value={value}>{children}</ListenVolumeContext.Provider>;
};

/** This person's volume for me; full volume outside a meeting. */
export const useListening = (identity: string | undefined) => {
  const context = useContext(ListenVolumeContext);
  const listening = identity && context ? context.of(identity) : FULL;
  return {
    ...listening,
    lowered: listening.muted || listening.level < 1,
    set: (next: Partial<Listening>) => { if (identity) context?.set(identity, next); },
  };
};

export const VolumeIcon: React.FC<{ identity: string }> = ({ identity }) => {
  const { muted, level } = useListening(identity);
  const Icon = muted || level === 0 ? VolumeX : level < 1 ? Volume1 : Volume2;
  return <Icon className="icon" aria-hidden="true" />;
};

/** "muted for you" or "40 %": what marks a tile and a list row while the volume is not full. */
export const useVolumeMark = (identity: string | undefined) => {
  const { muted, level, lowered } = useListening(identity);
  if (!lowered) return null;
  return muted ? t`Muted for you` : `${Math.round(level * 100)} %`;
};

/** iOS ignores a page's volume and plays everything at full; there only muting works. */
const canSetVolume = (() => {
  if (typeof document === 'undefined') return true;
  const probe = document.createElement('audio');
  probe.volume = 0.5;
  return probe.volume === 0.5;
})();

/** Slider, mute and reset for one person, in the tile popover, the tile sheet and the people list. */
export const VolumeControl: React.FC<{ identity: string; name: string }> = ({ identity, name }) => {
  const { level, muted, lowered, set } = useListening(identity);
  const percent = Math.round(level * 100);
  return (
    <div className="mvol">
      {canSetVolume && <div className="mvol__slider">
        <VolumeIcon identity={identity} />
        <input
          type="range"
          className="wb__range"
          min={0}
          max={100}
          step={5}
          value={percent}
          disabled={muted}
          aria-label={t`Volume of ${name} for you`}
          aria-valuetext={`${percent} %`}
          onChange={event => set({ level: Number(event.target.value) / 100 })}
        />
        <span className="mvol__value fig">{percent} %</span>
      </div>}
      <label className="mswitch">
        <span><Trans>Mute for me</Trans></span>
        <Switch checked={muted} label={t`Mute ${name} for me`} onChange={next => set({ muted: next })} />
      </label>
      <div className="mvol__foot">
        <span className="field__help"><Trans>Only you hear this. Everyone else hears {name} as before.</Trans></span>
        {lowered && <Button variant="ghost" size="sm" onClick={() => set(FULL)}><Trans>Reset</Trans></Button>}
      </div>
    </div>
  );
};
