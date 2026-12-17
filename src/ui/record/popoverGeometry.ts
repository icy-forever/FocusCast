interface ClientBox { readonly left: number; readonly top: number; readonly width: number; readonly height: number }

/** Use CSS pixels relative to this window (the system handles display scale and screen origin). */
export function placeRecorderPopover(viewport: { readonly width: number; readonly height: number },
  anchor: ClientBox, dock: ClientBox, naturalWidth: number, naturalHeight: number) {
  const inset = 8;
  const gap = 8;
  const width = Math.max(1, Math.min(naturalWidth, viewport.width - 2 * inset));
  const topEnd = Math.min(viewport.height - inset, dock.top - gap);
  const bottomStart = Math.max(inset, dock.top + dock.height + gap);
  const above = Math.max(0, topEnd - inset);
  const below = Math.max(0, viewport.height - inset - bottomStart);
  const side = above >= naturalHeight || above >= below ? 'above' : 'below';
  const maxHeight = Math.min(Math.max(1, viewport.height - 2 * inset), Math.max(1, side === 'above' ? above : below));
  const height = Math.min(maxHeight, naturalHeight);
  const left = Math.max(inset, Math.min(viewport.width - width - inset, anchor.left + (anchor.width - width) / 2));
  const top = Math.max(inset, Math.min(viewport.height - height - inset, side === 'above' ? topEnd - height : bottomStart));
  return { left, top, width, maxHeight, side } as const;
}
