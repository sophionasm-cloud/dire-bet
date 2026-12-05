export type CompressedImage = { dataUrl: string; contentType: 'image/jpeg'; byteSize: number };

const MAX_EDGE = 1080;
const MAX_BYTES = 400 * 1024;

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality));
}

async function loadBitmap(file: File): Promise<{ width: number; height: number; draw: (canvas: HTMLCanvasElement) => void; close: () => void }> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    return {
      width: bitmap.width,
      height: bitmap.height,
      draw: (canvas) => canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height),
      close: () => bitmap.close(),
    };
  }
  const url = URL.createObjectURL(file);
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('The image could not be read.'));
    image.src = url;
  });
  return {
    width: image.naturalWidth,
    height: image.naturalHeight,
    draw: (canvas) => canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height),
    close: () => URL.revokeObjectURL(url),
  };
}

export async function compressImage(file: File): Promise<CompressedImage> {
  if (!file.type.startsWith('image/')) throw new Error('Choose an image file.');
  const source = await loadBitmap(file);
  try {
    let scale = Math.min(1, MAX_EDGE / Math.max(source.width, source.height));
    for (let attempt = 0; attempt < 7; attempt += 1) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(source.width * scale));
      canvas.height = Math.max(1, Math.round(source.height * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('The image could not be prepared.');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      source.draw(canvas);
      let quality = 0.86;
      for (let pass = 0; pass < 6; pass += 1) {
        const blob = await canvasToBlob(canvas, quality);
        if (blob && blob.size <= MAX_BYTES) {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(new Error('The image could not be prepared.'));
            reader.readAsDataURL(blob);
          });
          return { dataUrl, contentType: 'image/jpeg', byteSize: blob.size };
        }
        quality -= 0.12;
      }
      scale *= 0.82;
    }
  } finally {
    source.close();
  }
  throw new Error('The image is still too large. Try a smaller photo.');
}
