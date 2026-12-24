import { useEffect, useState } from 'react';

export default function FullScreenButton() {
  const [isFull, setIsFull] = useState(false);

  useEffect(() => {
    let active = true;
    window.posApi
      .isFullScreen()
      .then((value) => {
        if (active) setIsFull(value);
      })
      .catch(() => {});
    const off = window.posApi.onFullScreenChange((value) => setIsFull(value));
    return () => {
      active = false;
      off();
    };
  }, []);

  async function toggle() {
    try {
      setIsFull(await window.posApi.toggleFullScreen());
    } catch {
      // Keep the current label if the window cannot change state.
    }
  }

  return (
    <button
      className="btn small"
      onClick={toggle}
      title="Toggle full screen (F11)"
      aria-pressed={isFull}
    >
      {isFull ? 'Windowed (F11)' : 'Full Screen (F11)'}
    </button>
  );
}
