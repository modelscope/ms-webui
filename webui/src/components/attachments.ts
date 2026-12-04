// Copyright (c) ModelScope Contributors. All rights reserved.

import type { MessageKey } from '@/i18n';

/** Single entry for chat attachment images: longest side compressed to 1120, converted to JPEG (transparent areas on a white background). Multimodal models' effective resolution is around this scale (larger only wastes tokens) and data URLs are persisted with messages (originals of several MB would hit storage quotas). Shared by ChatPage and each page's PageAssistant. */
export async function normalizeImage(file: File, t: (key: MessageKey) => string): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1120 / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(t('chat.canvasFail'));
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.85);
}
