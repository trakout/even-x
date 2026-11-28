import jsQR from "jsqr";
import { parsePairingQr } from "./pairing";

type Pairing = ReturnType<typeof parsePairingQr>;
const cameraHelp = "Live camera unavailable. Allow camera access in your phone/app settings and retry, or enter the server address and pairing key manually.";

export function scanPairingQr(dialog: HTMLDialogElement): Promise<Pairing | undefined> {
  const video = dialog.querySelector("video")!;
  const cancel = dialog.querySelector("button")!;
  const status = dialog.querySelector("p")!;
  status.textContent = "Point the camera at the installer’s QR code. Scanning is automatic.";
  return new Promise((resolve, reject) => {
    let finished = false;
    let stream: MediaStream | undefined;
    let frame = 0;
    const stop = (source?: MediaStream) => source?.getTracks().forEach(track => track.stop());
    const finish = (result?: Pairing, error?: Error) => {
      if (finished) return;
      finished = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach(track => track.removeEventListener("ended", onError));
      stop(stream);
      video.pause();
      video.srcObject = null;
      cancel.removeEventListener("click", onCancel);
      dialog.removeEventListener("cancel", onCancel);
      window.removeEventListener("pagehide", onCancel);
      video.removeEventListener("error", onError);
      dialog.close();
      if (error) reject(error);
      else resolve(result);
    };
    const onCancel = (event: Event) => { event.preventDefault(); finish(); };
    const onError = () => finish(undefined, new Error(cameraHelp));
    cancel.addEventListener("click", onCancel);
    dialog.addEventListener("cancel", onCancel);
    window.addEventListener("pagehide", onCancel);
    video.addEventListener("error", onError);
    void (async () => {
      try {
        dialog.showModal();
        const acquired = await navigator.mediaDevices.getUserMedia({
          audio: false, video: { facingMode: { ideal: "environment" } },
        });
        // Permission prompts cannot be aborted; dispose of streams arriving after cancellation.
        if (finished) { stop(acquired); return; }
        stream = acquired;
        stream.getTracks().forEach(track => track.addEventListener("ended", onError));
        video.srcObject = stream;
        video.muted = true;
        await video.play();
        if (finished) return;
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) throw new Error(cameraHelp);
        const scan = () => {
          if (finished) return;
          try {
            if (video.readyState >= 2 && video.videoWidth && video.videoHeight) {
              const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
              canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
              canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const code = jsQR(pixels.data, pixels.width, pixels.height);
              if (code) {
                let pairing: Pairing | undefined;
                try { pairing = parsePairingQr(code.data); }
                catch { status.textContent = "Not a valid pairing QR. Scan the QR printed by the X-Gaze installer."; }
                if (pairing) { finish(pairing); return; }
              }
            }
            frame = requestAnimationFrame(scan);
          } catch { onError(); }
        };
        frame = requestAnimationFrame(scan);
      } catch { if (!finished) onError(); }
    })();
  });
}
