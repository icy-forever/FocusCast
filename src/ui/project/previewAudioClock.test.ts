import { describe, expect, it } from 'vitest';
import { audioClockCorrection } from './previewAudioClock';

describe('audio clock correction', () => {
  it('rebases on seek/restart even when correction is cooling down', () => {
    expect(audioClockCorrection(6,5.98,2,true,0)).toEqual({align:true,rate:2});
    expect(audioClockCorrection(6,6,2,true,0)).toEqual({align:false,rate:2});
  });
  it('uses bounded rate trim, not repeated decoder seeks for 40–70 ms of error', () => {
    const ahead=audioClockCorrection(0, .048, 1, false, 500);
    const behind=audioClockCorrection(.070, 0, 1, false, 500);
    expect(ahead.align).toBe(false);
    expect(ahead.rate).toBeLessThan(1);
    expect(behind).toEqual({align:false,rate:1.034});
    expect(audioClockCorrection(2,1.995,1,false,50)).toEqual({align:false,rate:1});
  });
  it('does not drop out in a seek loop, but can recover a large sustained divergence', () => {
    expect(audioClockCorrection(15,14.7,1,false,111).align).toBe(false);
    expect(audioClockCorrection(15,14.7,1,false,220)).toEqual({align:true,rate:1});
  });
});
