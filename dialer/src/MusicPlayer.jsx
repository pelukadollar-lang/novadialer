import { useEffect, useRef, useState } from 'react';
import './MusicPlayer.css';

/* Música de fondo de NovaDialer.
   - Al terminar la canción espera 5 s y la repite.
   - Un único <audio> vive mientras la página está abierta: no se corta al pasar del login al dashboard.
   - Los navegadores no dejan sonar solos: arranca con el primer clic/tecla/toque del usuario.
   - Se pausa sola mientras hay una llamada activa (evento 'nd-call') y se reanuda al terminar.
   - El volumen y el silencio se recuerdan en este navegador. */
const SRC = '/music.mp3';
const K_VOL = 'novadialer_music_vol';
const K_MUTE = 'novadialer_music_muted';
const REPLAY_GAP_MS = 5000; // pausa entre repeticiones

let audio = null;
function getAudio() {
  if (!audio && typeof Audio !== 'undefined') {
    audio = new Audio(SRC);
    audio.loop = false; // al terminar espera 5 s y vuelve a empezar (ver 'ended')
    audio.preload = 'auto';
  }
  return audio;
}
const readNum = (k, d) => { try { const v = parseFloat(localStorage.getItem(k)); return Number.isFinite(v) ? v : d; } catch { return d; } };

export default function MusicPlayer({ inApp }) {
  const [vol, setVol] = useState(() => readNum(K_VOL, 0.6));
  const [muted, setMuted] = useState(() => { try { return localStorage.getItem(K_MUTE) === '1'; } catch { return false; } });
  const [playing, setPlaying] = useState(() => !!audio && !audio.paused);
  const [inCall, setInCall] = useState(false);
  const [broken, setBroken] = useState(false);
  const mutedRef = useRef(muted); mutedRef.current = muted;
  const callRef = useRef(false); callRef.current = inCall;

  const tryPlay = () => {
    const a = getAudio();
    if (!a || mutedRef.current || callRef.current || !a.paused) return;
    a.play().then(() => setPlaying(true)).catch(() => { /* aún sin permiso del navegador */ });
  };

  useEffect(() => {
    const a = getAudio();
    if (!a) return undefined;
    const onErr = () => setBroken(true);
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    let gap = null;
    const onEnded = () => {
      setPlaying(false);
      a.currentTime = 0;
      clearTimeout(gap);
      gap = setTimeout(() => tryPlay(), REPLAY_GAP_MS);
    };
    a.addEventListener('ended', onEnded);
    a.addEventListener('error', onErr);
    a.addEventListener('play', onPlay);
    a.addEventListener('pause', onPause);
    tryPlay();
    const gesture = () => tryPlay();
    const evs = ['pointerdown', 'keydown', 'touchstart'];
    evs.forEach((e) => window.addEventListener(e, gesture, { passive: true }));
    const onCall = (e) => {
      const active = !!(e.detail && e.detail.active);
      callRef.current = active; setInCall(active);
      if (active) a.pause(); else tryPlay();
    };
    window.addEventListener('nd-call', onCall);
    return () => {
      a.removeEventListener('error', onErr); a.removeEventListener('play', onPlay); a.removeEventListener('pause', onPause); a.removeEventListener('ended', onEnded); clearTimeout(gap);
      evs.forEach((e) => window.removeEventListener(e, gesture));
      window.removeEventListener('nd-call', onCall);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const a = getAudio(); if (!a) return;
    a.volume = Math.min(1, Math.max(0, vol));
    try { localStorage.setItem(K_VOL, String(vol)); } catch { /* */ }
  }, [vol]);

  useEffect(() => {
    const a = getAudio(); if (!a) return;
    try { localStorage.setItem(K_MUTE, muted ? '1' : '0'); } catch { /* */ }
    if (muted) a.pause(); else tryPlay();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [muted]);

  if (broken) return null; // sin archivo de música: no muestra el control

  const off = muted || !playing || inCall;
  return (
    <div className={`nd-music${inApp ? ' is-app' : ''}${off ? ' is-off' : ''}`}>
      <button
        type="button"
        className="nd-music-btn"
        onClick={() => setMuted((m) => !m)}
        aria-label={muted ? 'Activar música' : 'Silenciar música'}
        title={inCall ? 'Música en pausa durante la llamada' : muted ? 'Activar música' : 'Silenciar música'}
      >
        {off ? (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M11 5 6 9H2v6h4l5 4V5z" /><line x1="22" y1="9" x2="16" y2="15" /><line x1="16" y1="9" x2="22" y2="15" /></svg>
        ) : (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M11 5 6 9H2v6h4l5 4V5z" /><path d="M15.5 8.5a5 5 0 0 1 0 7" /><path d="M18.5 5.5a9 9 0 0 1 0 13" /></svg>
        )}
      </button>
      <input
        className="nd-music-vol"
        type="range" min="0" max="1" step="0.01"
        value={vol}
        onChange={(e) => { setVol(parseFloat(e.target.value)); if (muted && parseFloat(e.target.value) > 0) setMuted(false); }}
        aria-label="Volumen de la música"
      />
    </div>
  );
}
