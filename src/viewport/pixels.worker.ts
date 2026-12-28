/** One channel of an image, to be put into all of them. */
export interface Channel { index: number; scale: number; bias: number }
/** @param longest how many pixels a side can have. */
export interface Job { blob: Blob; longest: number; channel?: Channel }

async function unpack({ blob, longest, channel }: Job): Promise<ImageBitmap> {
  const as: ImageBitmapOptions = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
  // USD's UV origin is the bottom left corner.
  const image = await createImageBitmap(blob, { ...as, imageOrientation: 'flipY' });
  const scale = Math.min(1, longest / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale)), height = Math.max(1, Math.round(image.height * scale));
  if (!channel) {
    if (scale === 1) return image;
    const small = await createImageBitmap(image, { ...as, resizeWidth: width, resizeHeight: height, resizeQuality: 'medium' });
    image.close();
    return small;
  }
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0, width, height);
  image.close();
  const pixels = ctx.getImageData(0, 0, width, height), d = pixels.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = d[i + 1] = d[i + 2] = d[i + channel.index] * channel.scale + channel.bias * 255;
    d[i + 3] = 255;
  }
  return createImageBitmap(pixels, as);
}

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  const image = await unpack(data).catch(() => null);
  self.postMessage(image, { transfer: image ? [image] : [] });
};
