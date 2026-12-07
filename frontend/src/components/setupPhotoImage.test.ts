import { describe, expect, it, vi } from 'vitest';
import { drawSetupPhoto, encodeSetupPhoto, maskBetween, photoSize } from './setupPhotoImage';

const jpegStart = [0xff, 0xd8];
const jpegScan = [0xff, 0xda, 0, 2, 0xff, 0xd9];

function jpegWith(...segments: number[][]) {
  return new Blob([new Uint8Array([...jpegStart, ...segments.flat(), ...jpegScan])], {
    type: 'image/jpeg',
  });
}

describe('preparação local da foto do posto de trabalho', () => {
  it('limita a maior dimensão preservando a proporção', () => {
    expect(photoSize({ width: 4000, height: 3000 } as ImageBitmap)).toEqual({
      width: 1600,
      height: 1200,
    });
    expect(photoSize({ width: 240, height: 400 } as ImageBitmap)).toEqual({
      width: 240,
      height: 400,
    });
  });

  it('grava a tarja sobre a imagem e arredonda as bordas para fora', () => {
    const context = { fillStyle: '', fillRect: vi.fn(), drawImage: vi.fn() };
    const canvas = {
      width: 100,
      height: 100,
      getContext: vi.fn().mockReturnValue(context),
    } as unknown as HTMLCanvasElement;
    const photo = {} as ImageBitmap;
    const mask = maskBetween({ x: 0.416, y: 0.536 }, { x: 0.123, y: 0.245 });

    drawSetupPhoto(canvas, photo, [mask]);

    expect(canvas.getContext).toHaveBeenCalledWith('2d', { alpha: false });
    expect(context.drawImage).toHaveBeenCalledWith(photo, 0, 0, 100, 100);
    expect(context.fillStyle).toBe('#000');
    expect(context.fillRect).toHaveBeenLastCalledWith(12, 24, 30, 30);
    expect(context.drawImage.mock.invocationCallOrder[0])
      .toBeLessThan(context.fillRect.mock.invocationCallOrder[1]);
  });

  it('exporta o JPEG do canvas e rejeita um formato alternativo', async () => {
    const jpeg = jpegWith();
    const toBlob = vi.fn((callback: BlobCallback) => callback(jpeg));
    const canvas = { toBlob } as unknown as HTMLCanvasElement;

    await expect(encodeSetupPhoto(canvas)).resolves.toBe(jpeg);
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.9);

    toBlob.mockImplementationOnce((callback) => callback(new Blob([], { type: 'image/png' })));
    await expect(encodeSetupPhoto(canvas)).rejects.toThrow('Não foi possível preparar a foto.');
  });

  it('remove os blocos de metadados inseridos pelo encoder e preserva o perfil de cor', async () => {
    const app1 = [0xff, 0xe1, 0, 3, 99];
    const app13 = [0xff, 0xed, 0, 3, 99];
    const comment = [0xff, 0xfe, 0, 3, 99];
    const colorProfile = [0xff, 0xe2, 0, 3, 100];
    const jpeg = jpegWith(app1, colorProfile, app1, app13, comment);
    const canvas = { toBlob: (callback: BlobCallback) => callback(jpeg) } as HTMLCanvasElement;

    const cleaned = await encodeSetupPhoto(canvas);

    expect(cleaned.type).toBe('image/jpeg');
    expect([...new Uint8Array(await cleaned.arrayBuffer())]).toEqual([
      ...jpegStart, ...colorProfile, ...jpegScan,
    ]);
  });

  it('rejeita um cabeçalho JPEG truncado antes de liberar o arquivo', async () => {
    const jpeg = new Blob([new Uint8Array([...jpegStart, 0xff, 0xe1, 0, 20, 1])], {
      type: 'image/jpeg',
    });
    const canvas = { toBlob: (callback: BlobCallback) => callback(jpeg) } as HTMLCanvasElement;

    await expect(encodeSetupPhoto(canvas)).rejects.toThrow('JPEG inválido.');
  });
});
