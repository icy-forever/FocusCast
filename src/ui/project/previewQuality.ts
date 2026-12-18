/**
 * Rendering commands can return quickly while the GPU/compositor still misses presentation.
 * Sample both the render cost and cadence of decoded display callbacks. Source material
 * intentionally played below 30 fps does not count as cadence starvation.
 */
export function createPreviewQuality(tiers: readonly number[] = [1080, 720, 480]) {
  let index = 0;
  let debt = 0;
  let prior = 0;
  return {
    get shortEdge() { return tiers[index]!; },
    resetCadence() { prior = 0; debt = 0; },
    observe(start: number, drawTime: number, expectedFps: number): number | undefined {
      const gap = prior === 0 ? 0 : start - prior;
      prior = start;
      const cadenceStarved = expectedFps >= 29.5 && gap > 38;
      const lost = cadenceStarved && gap > 75 ? 3 : cadenceStarved || drawTime > 30 ? 1 : -1;
      debt = Math.max(0, Math.min(8, debt + lost));
      if (debt !== 8 || index === tiers.length - 1) return undefined;
      index++;
      debt = 0;
      return tiers[index]!;
    },
  };
}
