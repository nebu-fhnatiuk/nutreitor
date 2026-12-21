/**
 * Reduce una imagen en el navegador (lado mayor `maxSide`, JPEG `quality`) antes de
 * mandarla a analizar. Devuelve el base64 SIN el prefijo `data:`. No guarda nada:
 * el bitmap y la URL temporal se liberan al terminar.
 */
export async function resizeImage(
  file: File,
  maxSide = 1024,
  quality = 0.8,
): Promise<{ base64: string; mediaType: "image/jpeg" }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("No pudimos leer la imagen. Probá con otra foto."));
      el.src = url;
    });
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Tu navegador no puede procesar la imagen.");
    // JPEG no tiene transparencia: sin fondo, los PNG transparentes quedan negros.
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", quality);
    canvas.width = canvas.height = 0;
    return { base64: dataUrl.slice(dataUrl.indexOf(",") + 1), mediaType: "image/jpeg" };
  } finally {
    URL.revokeObjectURL(url);
  }
}
