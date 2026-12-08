import type { ReactNode } from "react";

const S = ({ children, size = 18 }: { children: ReactNode; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);

export const Icons = {
  pan: () => (
    <S>
      <path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12" />
      <path d="M11 11.5v-7a1.5 1.5 0 0 1 3 0V12" />
      <path d="M14 6.5a1.5 1.5 0 0 1 3 0V12" />
      <path d="M17 8.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-2a6 6 0 0 1-5-2.7L4.3 14a1.6 1.6 0 0 1 2.6-1.9L8 13.5" />
    </S>
  ),
  line: () => (
    <S>
      <path d="M3.5 17.5 17.5 3.5l3 3-14 14z" />
      <path d="m7 14 1.5 1.5M10 11l1.5 1.5M13 8l1.5 1.5" />
    </S>
  ),
  polygon: () => (
    <S>
      <path d="M5 7 12 3l7 5-2 10H7z" />
      <circle cx="5" cy="7" r="1.2" fill="currentColor" />
      <circle cx="19" cy="8" r="1.2" fill="currentColor" />
      <circle cx="17" cy="18" r="1.2" fill="currentColor" />
    </S>
  ),
  freehand: () => (
    <S>
      <path d="M4 15c2-6 5-9 8-8s1 5 3 6 4-3 5-5" />
      <path d="M4 19c4 1 9 1 16-1" />
    </S>
  ),
  rectangle: () => (
    <S>
      <rect x="4" y="6" width="16" height="12" rx="1" />
    </S>
  ),
  ellipse: () => (
    <S>
      <ellipse cx="12" cy="12" rx="9" ry="6" />
    </S>
  ),
  point: () => (
    <S>
      <path d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11z" />
      <circle cx="12" cy="10" r="2.2" />
    </S>
  ),
  plus: () => (
    <S>
      <path d="M12 5v14M5 12h14" />
    </S>
  ),
  minus: () => (
    <S>
      <path d="M5 12h14" />
    </S>
  ),
  fit: () => (
    <S>
      <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
    </S>
  ),
  eye: () => (
    <S>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </S>
  ),
  eyeOff: () => (
    <S>
      <path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4M6.6 6.6C3.7 8.4 2 12 2 12s3.5 7 10 7a9.6 9.6 0 0 0 5.4-1.6" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </S>
  ),
  trash: () => (
    <S size={16}>
      <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />
    </S>
  ),
  target: () => (
    <S size={16}>
      <circle cx="12" cy="12" r="7" />
      <circle cx="12" cy="12" r="2" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
    </S>
  ),
  download: () => (
    <S size={16}>
      <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
    </S>
  ),
  upload: () => (
    <S size={16}>
      <path d="M12 20V9M7 14l5-5 5 5M5 4h14" />
    </S>
  ),
  sparkles: () => (
    <S>
      <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" />
      <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" />
    </S>
  ),
  layers: () => (
    <S>
      <path d="m12 3 9 5-9 5-9-5z" />
      <path d="m3 13 9 5 9-5" />
    </S>
  ),
  info: () => (
    <S>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8h.01" />
    </S>
  ),
  sliders: () => (
    <S>
      <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" />
      <circle cx="16" cy="6" r="2" />
      <circle cx="10" cy="12" r="2" />
      <circle cx="18" cy="18" r="2" />
    </S>
  ),
  list: () => (
    <S>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <circle cx="4.5" cy="6" r="1" fill="currentColor" />
      <circle cx="4.5" cy="12" r="1" fill="currentColor" />
      <circle cx="4.5" cy="18" r="1" fill="currentColor" />
    </S>
  ),
  refresh: () => (
    <S size={16}>
      <path d="M20 11a8 8 0 0 0-14.5-4.5L4 8M4 13a8 8 0 0 0 14.5 4.5L20 16" />
      <path d="M4 4v4h4M20 20v-4h-4" />
    </S>
  ),
  tag: () => (
    <S size={16}>
      <path d="M3 12V4h8l10 10-8 8z" />
      <circle cx="7.5" cy="8.5" r="1.3" />
    </S>
  ),
  sidebar: () => (
    <S>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
    </S>
  ),
  keyboard: () => (
    <S>
      <rect x="2.5" y="6" width="19" height="12" rx="2" />
      <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" />
    </S>
  ),
};
