/** Screen Wake Lock during playback, recording and export (re-acquired on return). */
let lock: WakeLockSentinel | null = null;
let wanted = 0;

export const wake = {
  async on() {
    wanted++;
    if (lock || !('wakeLock' in navigator)) return;
    try {
      lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => (lock = null));
    } catch {
      /* not allowed (e.g. hidden); ignore */
    }
  },
  off() {
    wanted = Math.max(0, wanted - 1);
    if (wanted === 0 && lock) {
      void lock.release();
      lock = null;
    }
  },
};

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && wanted > 0 && !lock) {
    wanted--;
    void wake.on();
  }
});
