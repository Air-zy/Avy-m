// Who avy isn't replying to right now, set by the mute tool. A mute only stops avy
// answering: the person keeps talking, everyone still sees them, and avy still reads them
// in the history. No discord permission is involved; this isn't a timeout.
//
// In memory on purpose: a restart clears them, which is the right way to fail for
// something that lasts an hour at most.
const MAX_MINUTES = 60;
const DEFAULT_MINUTES = 5;

const mutes = new Map(); // user id -> when the mute ends

// Returns the minutes actually set, after clamping to 1..MAX_MINUTES.
function mute(userId, minutes) {
  const mins = Math.max(1, Math.min(MAX_MINUTES, Math.round(Number(minutes)) || DEFAULT_MINUTES));
  mutes.set(userId, Date.now() + mins * 60_000);
  return mins;
}

function isMuted(userId) {
  const until = mutes.get(userId);
  if (until > Date.now()) return true;
  mutes.delete(userId);
  return false;
}

module.exports = { mute, isMuted };
