import { platformFeeAmount } from './platform-fee.util';

describe('platformFeeAmount', () => {
  it('is 1.5% of the stay amount at 150 bps, rounded to whole rupees', () => {
    expect(platformFeeAmount(10000, 150)).toBe(150);
    expect(platformFeeAmount(12345, 150)).toBe(185);
  });
  it('uses the standard rate after the early-host window', () => {
    expect(platformFeeAmount(10000, 600)).toBe(600);
  });
  it('never drops below Rs 1 and is 0 for no amount', () => {
    expect(platformFeeAmount(10, 150)).toBe(1);
    expect(platformFeeAmount(0, 150)).toBe(0);
  });
});
