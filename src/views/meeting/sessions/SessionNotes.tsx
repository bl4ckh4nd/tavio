import React, { useContext } from 'react';
import { api } from '../../../../convex/_generated/api';
import type { Id } from '../../../../convex/_generated/dataModel';
import { Trans } from '@lingui/react/macro';
import { Button, Notice } from '../../../components/ui';
import { withoutError } from '../../../hooks/useQueryResult';
import { MeetingRoomContext } from '../MeetingRoomContext';
import { useMeetingQuery } from '../useMeetingQuery';

// A failed editor download must leave the call and its controls available.
const MeetingDoc = React.lazy(() => import('../../../components/MeetingDoc').then(
  module => ({ default: module.MeetingDoc }),
  () => ({ default: ({ onClose }: { onClose: () => void }) => (
    <div className="mquiet">
      <Notice variant="error"><Trans>Notes could not be loaded. Leave the meeting and join again to retry.</Trans></Notice>
      <Button variant="secondary" onClick={onClose}><Trans>Close</Trans></Button>
    </div>
  ) }),
));

/** The meeting's notes, told which session is running so it can leave its date line. */
export const SessionNotes: React.FC<React.ComponentProps<typeof MeetingDoc>> = (props) => {
  const room = useContext(MeetingRoomContext);
  const sessions = withoutError(useMeetingQuery(
    api.roomSessions.current,
    room ? { roomId: room.roomId as Id<'rooms'>, accessToken: room.accessToken } : 'skip',
  ));
  return (
    <React.Suspense fallback={<p role="status" className="mquiet"><Trans>Loading notes...</Trans></p>}>
      <MeetingDoc {...props} sessionStartedAt={sessions?.current?.startedAt ?? null} />
    </React.Suspense>
  );
};
