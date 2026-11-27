import type { AppImageAsset, EvenAppBridge } from "@evenrealities/even_hub_sdk";
import jsQR from "jsqr";

export interface Connection { server: string; key?: string; token?: string }
export type PairingStorage = Pick<EvenAppBridge, "getLocalStorage" | "setLocalStorage">;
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

function decodeConnection(value: string | null): Connection | undefined {
  try {
    const saved = JSON.parse(value ?? "null");
    if (typeof saved?.server === "string") return {
      server: serverOrigin(saved.server),
      key: validKey(saved.key) ? saved.key : undefined,
      token: validKey(saved.token) ? saved.token : undefined,
    };
  } catch { /* Invalid stored data starts at pairing. */ }
}

export async function loadConnection(storage?: PairingStorage): Promise<Connection | undefined> {
  if (storage) {
    const native = await storage.getLocalStorage(storageKey);
    if (native) return decodeConnection(native);
  }
  let value;
  try { value = localStorage.getItem(storageKey); } catch { return undefined; }
  const saved = decodeConnection(value);
  if (storage && saved) {
    try { await saveConnection(saved, storage); }
    catch { /* Keep the existing web record and retry migration on the next launch. */ }
  }
  return saved;
}

export async function saveConnection(connection: Connection | undefined, storage?: PairingStorage) {
  if (storage) {
    // The SDK has no delete operation. "null" also prevents reimporting an old web record.
    if (!await storage.setLocalStorage(storageKey, JSON.stringify(connection ?? null))) {
      throw new Error("Could not save the pairing settings on this phone. Please retry.");
    }
    try { localStorage.removeItem(storageKey); } catch { /* Web storage can be disabled. */ }
  } else if (connection) {
    localStorage.setItem(storageKey, JSON.stringify(connection));
  } else {
    localStorage.removeItem(storageKey);
  }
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
    throw new Error("Scan the pairing QR printed by the X-Gaze server installer.");
  }
  return { server: serverOrigin(data.server), key: data.key };
}
