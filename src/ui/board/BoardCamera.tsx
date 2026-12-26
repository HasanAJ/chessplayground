import { useEffect, useRef, useState } from "react";
import { Camera, X } from "lucide-react";
import { useTranslation } from "../../i18n/LanguageProvider.tsx";
import type { RecognizedBoard } from "../../infrastructure/screenshot/recognizeBoard.ts";
import { scrollToBoard } from "./scrollToBoard.ts";

function stopTracks(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop());
}

function stopCamera(video: HTMLVideoElement) {
  stopTracks(video.srcObject as MediaStream | null);
  video.srcObject = null;
}

type CameraStatus =
  | "opening"
  | "ready"
  | "capturing"
  | "unavailable"
  | "unreadable"
  | "modelError";

export function BoardCamera({
  disabled,
  onOpenChange,
  onScan,
}: {
  disabled: boolean;
  onOpenChange: (open: boolean) => void;
  onScan: (result: RecognizedBoard) => void;
}) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const cameraRequest = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<CameraStatus>("opening");

  const canCapture =
    status === "ready" || status === "unreadable" || status === "modelError";
  useEffect(
    () => () => {
      cameraRequest.current?.abort();
      onOpenChange(false);
    },
    [onOpenChange],
  );

  function closeCamera() {
    cameraRequest.current?.abort();
    dialogRef.current?.close();
    onOpenChange(false);
  }

  async function openCamera() {
    const video = videoRef.current!;
    const request = new AbortController();
    cameraRequest.current = request;
    setStatus("opening");
    dialogRef.current?.showModal();
    onOpenChange(true);

    function unavailable() {
      if (request.signal.aborted) return;
      request.abort();
      setStatus("unavailable");
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 } },
      });
      if (request.signal.aborted) {
        stopTracks(stream);
        return;
      }
      video.srcObject = stream;
      request.signal.addEventListener("abort", () => stopCamera(video), {
        once: true,
      });
      stream.getVideoTracks()[0]?.addEventListener("ended", unavailable, {
        signal: request.signal,
      });
      await video.play();
      if (!request.signal.aborted) setStatus("ready");
    } catch {
      unavailable();
    }
  }

  async function captureBoard() {
    const video = videoRef.current!;
    const request = cameraRequest.current!;
    const size = Math.min(video.videoWidth, video.videoHeight);
    if (!canCapture || !size) return;

    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context) {
      request.abort();
      setStatus("unavailable");
      return;
    }
    // Match the center square shown by the camera preview's object-fit: cover.
    context.drawImage(
      video,
      (video.videoWidth - size) / 2,
      (video.videoHeight - size) / 2,
      size,
      size,
      0,
      0,
      size,
      size,
    );
    setStatus("capturing");
    const result =
      await import("../../infrastructure/screenshot/recognizeBoard.ts")
        .then(({ recognizePlayableBoard }) =>
          recognizePlayableBoard({ camera: canvas }, request.signal),
        )
        .catch(() => ({ state: "unavailable" }) as const);
    if (request.signal.aborted) return;
    if (result?.state !== "ready") {
      setStatus(result ? "modelError" : "unreadable");
      return;
    }
    closeCamera();
    onScan(result);
    scrollToBoard();
  }

  const label = t("position.camera.open");
  const error =
    status === "unavailable"
      ? t("position.camera.unavailable")
      : status === "modelError"
        ? t("position.recognition.unavailable")
        : status === "unreadable"
          ? t("position.camera.error")
          : null;
  return (
    <>
      <button
        type="button"
        className="board-image-trigger"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-label={label}
        title={label}
        onClick={() => void openCamera()}
      >
        <Camera size={17} aria-hidden="true" />
        <span className="board-camera-label">{label}</span>
        <span className="board-camera-short-label">
          {t("position.camera.scan")}
        </span>
      </button>
      <dialog
        ref={dialogRef}
        className="board-camera"
        aria-labelledby="board-camera-title"
        onCancel={(event) => {
          event.preventDefault();
          closeCamera();
        }}
      >
        <div className="board-camera-heading">
          <h2 id="board-camera-title">{label}</h2>
          <button
            type="button"
            className="icon-button"
            aria-label={t("position.camera.close")}
            onClick={closeCamera}
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        {error ? (
          <p className="fen-error" role="alert">
            {error}
          </p>
        ) : (
          <p className="board-camera-instructions">
            {t("position.camera.frame")}
          </p>
        )}
        <div className="board-camera-preview" hidden={status === "unavailable"}>
          <video ref={videoRef} muted playsInline aria-hidden="true" />
          {status === "opening" ? (
            <span role="status">{t("position.camera.opening")}</span>
          ) : (
            <div className="board-camera-guide" aria-hidden="true" />
          )}
        </div>
        {status !== "unavailable" && (
          <button
            type="button"
            className="new-game-button board-camera-capture"
            disabled={!canCapture}
            onClick={captureBoard}
          >
            <Camera size={17} aria-hidden="true" />
            {status === "capturing" ? (
              <span role="status">{t("position.recognition.reading")}</span>
            ) : (
              t("position.camera.capture")
            )}
          </button>
        )}
      </dialog>
    </>
  );
}
