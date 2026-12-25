import { screen, Size } from 'cc';

export function fitWebDesktop(): () => void {
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    document.getElementById('GameDiv')?.getAttribute('cc_exact_fit_screen') !==
      'false'
  ) {
    return () => undefined;
  }
  const fit = () => {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    screen.windowSize = new Size(
      window.innerWidth * ratio,
      window.innerHeight * ratio,
    );
  };
  window.addEventListener('resize', fit);
  fit();
  return () => window.removeEventListener('resize', fit);
}
