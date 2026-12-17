import { BRAND } from '../shared/brand';
import mark from '../shared/brand-assets/dotcue-small.svg';
import './BrandLockup.css';

export function BrandLockup() {
  return <div className="brand-lockup dotcue-lockup" role="img" aria-label={BRAND.name}>
    <img className="dotcue-lockup__mark" src={mark} alt="" width={26} height={26} draggable={false} />
    <span className="brand-lockup__name dotcue-lockup__label" aria-hidden="true">
      <span className="dotcue-lockup__wordmark" />
      <span className="dotcue-lockup__companion"><span>·</span> {BRAND.companionName}</span>
    </span>
  </div>;
}
