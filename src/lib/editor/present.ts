import { writable } from 'svelte/store';
import { addToast } from '$lib/stores/app';

export const presenting = writable(false);

// present is the browser's own fullscreen, escape leaves it like everywhere
export function togglePresent() {
  if (document.fullscreenElement) {
    void document.exitFullscreen().catch(() => {});
    return;
  }
  document.documentElement.requestFullscreen().catch(() => {
    addToast('This browser did not allow fullscreen', 'warning');
  });
}

// browsers only allow fullscreen after a tap, click or key press, so if the
// first try is turned down the first gesture on the page tries again
export function startFullscreen(): () => void {
  if (!document.fullscreenEnabled || document.fullscreenElement) return () => {};

  function stop() {
    window.removeEventListener('pointerup', onGesture, true);
    window.removeEventListener('keydown', onGesture, true);
  }

  // a gesture the browser does not count, like a pen lifted without a press,
  // leaves it listening for the next one
  function onGesture(e: Event) {
    if (e instanceof KeyboardEvent && e.key === 'Escape') return;
    if (document.fullscreenElement) {
      stop();
      return;
    }
    document.documentElement.requestFullscreen().then(stop, () => {});
  }

  let stopped = false;
  document.documentElement.requestFullscreen().catch(() => {
    if (stopped) return;
    window.addEventListener('pointerup', onGesture, true);
    window.addEventListener('keydown', onGesture, true);
  });
  return () => {
    stopped = true;
    stop();
  };
}

export function watchFullscreen(): () => void {
  const onchange = () => presenting.set(document.fullscreenElement !== null);
  document.addEventListener('fullscreenchange', onchange);
  return () => document.removeEventListener('fullscreenchange', onchange);
}
