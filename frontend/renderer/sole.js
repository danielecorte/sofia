// Dov'è il sole nello sfondo del chiosco: si guarda verso sud, quindi sorge a est (a sinistra), a metà giornata è
// nel punto più alto e tramonta a ovest (a destra), con gli orari veri di alba e tramonto. Le misure sono in
// percentuale dello schermo (gli sfondi sono 1920x1080): left/right gli estremi, low l'orizzonte, high il culmine.
// size è il raggio del disco (in % della larghezza), 0 = sfondo senza cielo di giorno: si muove solo la luce.
const PATHS = {
  mare: { left: 10, right: 90, low: 57, high: 13, size: 3.6 },
  bosco: { left: 14, right: 86, low: 62, high: 13, size: 3.6 },
  stanza: { left: 10, right: 27.5, low: 50, high: 21, size: 2.2 },   // dentro la finestra
  altro: { left: 8, right: 92, low: 55, high: 8, size: 0 },
};

/** minutes, rise, set: minuti dall'inizio del giorno. Prima dell'alba e dopo il tramonto resta sotto l'orizzonte. */
export function sunAt(minutes, rise, set, background) {
  const p = PATHS[background] || PATHS.altro;
  const f = Math.min(1, Math.max(0, (minutes - rise) / Math.max(1, set - rise)));
  const height = Math.sin(Math.PI * f);
  const warm = Math.max(0, 1 - height / 0.45);   // basso sull'orizzonte: arancione
  const mix = (a, b) => Math.round(a + (b - a) * warm);
  return {
    x: p.left + (p.right - p.left) * f, y: p.low - (p.low - p.high) * height, size: p.size,
    rays: Math.min(1, height / 0.5),   // basso, dietro alberi e colline, niente raggi
    color: `255, ${mix(246, 176)}, ${mix(207, 92)}`,
  };
}
