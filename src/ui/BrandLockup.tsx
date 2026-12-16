import { BRAND } from '../shared/brand';

export function BrandLockup() {
  return <div className="brand-lockup" aria-label={BRAND.name}>
    <span className="brand-lockup__mark" aria-hidden="true">
      <svg viewBox="0 0 32 32" focusable="false">
        <path d="M5 11V5h6m10 0h6v6m0 10v6h-6m-10 0H5v-6" />
        <circle cx="16" cy="16" r="6" />
        <path className="brand-lockup__axis" d="M16 10v2m0 8v2m-6-6h2m8 0h2" />
        <circle className="brand-lockup__dot" cx="16" cy="16" r="2" />
      </svg>
    </span>
    <span className="brand-lockup__name">{BRAND.name}</span>
  </div>;
}
