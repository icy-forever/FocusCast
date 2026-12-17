import { describe, expect, it } from 'vitest';
import { createTimeMapper } from '../../domain/timeMapper';
import { followScroll, groupMarks, visibleMarks } from './timelineNavigators';

describe('Studio timeline navigation', () => {
  it('hides cut marks without changing the source anchor and maps speed changes', () => {
    const marks = [{ id:'a',t:3.035,label:'边沿' },{ id:'x',t:1,label:'被裁掉' }];
    const cut = createTimeMapper(3.279,[{ id:'cut',start:.8,end:1.5 }],[{ start:2,end:3,speed:2 }]);
    const filtered = visibleMarks(marks,cut);
    expect(filtered.map((p) => p.id)).toEqual(['a']);
    expect(filtered[0]?.t).toBe(3.035);
    expect(filtered[0]?.output).toBeCloseTo(1.835,5);
    expect(visibleMarks(marks,createTimeMapper(3.279,[],[])).map(p=>p.output)).toEqual([1,3.035]);
  });

  it('groups three close marks without collapsing any of the three choices', () => {
    const marks=[8.522,8.584,8.647].map((t,i)=>({id:String(i),t,label:String(i),output:t}));
    const groups=groupMarks(marks,12,740);
    expect(groups).toEqual([marks]);
    expect(groups[0]?.map((m)=>m.output)).toEqual([8.522,8.584,8.647]);
    expect(groupMarks(marks,12,5900)).toEqual(marks.map(m=>[m]));
  });

  it('follows a zoomed playhead, leaves it alone in the safe viewport and clamps endpoints', () => {
    const left=followScroll(8*960*2.63/8,0,960,7*960);
    expect(left).toBeGreaterThan(0);
    expect(followScroll(8*960*2.65/8,left,960,7*960)).toBe(left);
    expect(followScroll(8000,left,960,7*960)).toBe(7*960);
    expect(followScroll(0,left,960,7*960)).toBe(0);
  });
});
