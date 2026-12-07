import { describe, expect, it, vi } from 'vitest';
import { drawSetupPhoto, encodeSetupPhoto, maskBetween, photoSize } from './setupPhotoImage';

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
    const jpeg = new Blob(['imagem reencodificada'], { type: 'image/jpeg' });
    const toBlob = vi.fn((callback: BlobCallback) => callback(jpeg));
    const canvas = { toBlob } as unknown as HTMLCanvasElement;

    await expect(encodeSetupPhoto(canvas)).resolves.toBe(jpeg);
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.9);

    toBlob.mockImplementationOnce((callback) => callback(new Blob([], { type: 'image/png' })));
    await expect(encodeSetupPhoto(canvas)).rejects.toThrow('Não foi possível preparar a foto.');
  });
});
