import type { AppImageAsset } from "@evenrealities/even_hub_sdk";
import jsQR from "jsqr";

export interface Connection { server: string; token: string }
const storageKey = "even-x.connection";
export const validKey = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);

export function serverOrigin(address: string): string {
  const url = new URL(address.trim());
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Enter the HTTPS server address printed by the installer.");
  }
  return url.origin;
}

export function loadConnection(): Connection | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (saved && validKey(saved.token)) return { server: serverOrigin(saved.server), token: saved.token };
  } catch { /* A fresh or invalid configuration starts at pairing. */ }
}

export function saveConnection(connection?: Connection) {
  if (connection) localStorage.setItem(storageKey, JSON.stringify(connection));
  else localStorage.removeItem(storageKey);
}

export async function readPairingQr(photo: AppImageAsset): Promise<{ server: string; key: string }> {
  const img = new Image();
  img.src = photo.base64.startsWith("data:") ? photo.base64 : `data:${photo.mimeType};base64,${photo.base64}`;
  await img.decode();
  const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Enter the server address and pairing key manually.");
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const code = jsQR(pixels.data, pixels.width, pixels.height);
  let data;
  try { data = JSON.parse(code?.data ?? ""); } catch { /* Show pairing instructions below. */ }
  if (typeof data?.server !== "string" || !validKey(data.key)) {
    throw new Error("Scan the pairing QR printed by the Even X server installer.");
  }
  return { server: serverOrigin(data.server), key: data.key };
}
