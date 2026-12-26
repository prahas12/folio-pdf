export function LogoMark({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <rect x="2" y="2" width="15" height="20" rx="2" fill="#0d6b66" />
      <rect x="7" y="5" width="15" height="17" rx="2" fill="#18324a" />
      <path d="M10.5 10h8M10.5 13.5h8M10.5 17h5" stroke="#f8fafc" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
