import React from 'react';

/** Mouse silhouette with small colour dots standing in for the RGB light. */
export function MspeechIcon({ size = 20, active = false }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className="ms-icon"
      data-active={active ? 'true' : 'false'}
    >
      <path
        d="M8.3 21h7.4A4.8 4.8 0 0 0 20.5 16V8.8A5.3 5.3 0 0 0 15.2 3.5H8.8A5.3 5.3 0 0 0 3.5 8.8V16A4.8 4.8 0 0 0 8.3 21Z"
        stroke="currentColor"
        strokeWidth="1.7"
      />
      <path d="M3.8 10.5h16.4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <rect x="10.6" y="6.1" width="2.8" height="3" rx="1.4" fill="currentColor" />
      <circle cx="18.1" cy="6.5" r="1.45" fill="#27B6A6" />
      <circle cx="20.4" cy="9.7" r="1.25" fill="#F0AD4E" />
      <circle cx="19.7" cy="13.1" r="1.1" fill="#D56B86" />
      <path d="M8.1 16.7h7.8M9 18.8h6" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" opacity="0.6" />
    </svg>
  );
}

export function DeviceGlyph() {
  return (
    <svg width="30" height="30" viewBox="0 0 36 36" fill="none" aria-hidden="true" focusable="false">
      <rect x="6" y="4" width="24" height="28" rx="12" fill="currentColor" opacity="0.08" />
      <path
        d="M13 31h10a6 6 0 0 0 6-6V12a7.5 7.5 0 0 0-7.5-7.5h-7A7.5 7.5 0 0 0 7 12v13a6 6 0 0 0 6 6Z"
        stroke="currentColor"
        strokeWidth="1.8"
      />
      <path d="M7.2 15h21.6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <rect x="16" y="9" width="4" height="4.2" rx="2" fill="currentColor" />
    </svg>
  );
}
