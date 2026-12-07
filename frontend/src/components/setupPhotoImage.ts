export const SETUP_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const MAX_SETUP_PHOTO_BYTES = 10 * 1024 * 1024;
const MAX_SETUP_PHOTO_EDGE = 1600;

export type PhotoPoint = { x: number; y: number };
export type PhotoMask = PhotoPoint & { width: number; height: number };

export function photoSize(photo: ImageBitmap) {
  const scale = Math.min(1, MAX_SETUP_PHOTO_EDGE / Math.max(photo.width, photo.height));
  return {
    width: Math.max(1, Math.round(photo.width * scale)),
    height: Math.max(1, Math.round(photo.height * scale)),
  };
}

export function maskBetween(start: PhotoPoint, end: PhotoPoint): PhotoMask {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(start.x - end.x),
    height: Math.abs(start.y - end.y),
  };
}

export function drawSetupPhoto(canvas: HTMLCanvasElement, photo: ImageBitmap, masks: PhotoMask[]) {
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('Prévia indisponível.');

  const { width, height } = canvas;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.drawImage(photo, 0, 0, width, height);
  context.fillStyle = '#000';
  for (const mask of masks) {
    const left = Math.floor(mask.x * width);
    const top = Math.floor(mask.y * height);
    const right = Math.ceil((mask.x + mask.width) * width);
    const bottom = Math.ceil((mask.y + mask.height) * height);
    context.fillRect(left, top, right - left, bottom - top);
  }
}

async function stripJpegMetadata(jpeg: Blob): Promise<Blob> {
  const bytes = new Uint8Array(await jpeg.arrayBuffer());
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error('JPEG inválido.');
  }

  const sections: Blob[] = [];
  let start = 2;
  let keepFrom = 0;
  while (bytes[start] === 0xff && start + 1 < bytes.length) {
    let markerOffset = start + 1;
    while (bytes[markerOffset] === 0xff) markerOffset += 1;
    const marker = bytes[markerOffset];
    if (marker === 0xda) {
      if (!sections.length) return jpeg;
      return new Blob([...sections, jpeg.slice(keepFrom)], { type: 'image/jpeg' });
    }

    const length = bytes[markerOffset + 1] * 256 + bytes[markerOffset + 2];
    const end = markerOffset + 1 + length;
    if (!(length >= 2 && end <= bytes.length)) break;

    // APP1 contém EXIF/XMP, APP13 contém IPTC e COM contém comentários livres.
    if (marker === 0xe1 || marker === 0xed || marker === 0xfe) {
      sections.push(jpeg.slice(keepFrom, start));
      keepFrom = end;
    }
    start = end;
  }
  throw new Error('JPEG inválido.');
}

export async function encodeSetupPhoto(canvas: HTMLCanvasElement): Promise<Blob> {
  const jpeg = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob || blob.type !== 'image/jpeg') {
        reject(new Error('Não foi possível preparar a foto.'));
        return;
      }
      resolve(blob);
    }, 'image/jpeg', 0.9);
  });
  return stripJpegMetadata(jpeg);
}
