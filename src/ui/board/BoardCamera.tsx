import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Camera, X } from "lucide-react";
import { useTranslation } from "../../i18n/LanguageProvider.tsx";
import type { RecognizedBoard } from "../../infrastructure/screenshot/recognizeBoard.ts";
import { scrollToBoard } from "./scrollToBoard.ts";

const SAMPLE_INTERVAL_MS = 250;
const RETRY_DELAY_MS = 1000;

function frameContext(size: number, willReadFrequently = false) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  return canvas.getContext("2d", { willReadFrequently });
}

// Both preview detection and recognition use the center square visible
// through the video's object-fit: cover.
function drawFrame(video: HTMLVideoElement, context: CanvasRenderingContext2D) {
  const size = Math.min(video.videoWidth, video.videoHeight);
  context.drawImage(
    video,
    (video.videoWidth - size) / 2,
    (video.videoHeight - size) / 2,
    size,
    size,
    0,
    0,
    context.canvas.width,
    context.canvas.height,
  );
}

type CameraStatus =
  | "opening"
  | "ready"
  | "retrying"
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
  const capturing = useRef(false);
  const [status, setStatus] = useState<CameraStatus>("opening");
  const [detected, setDetected] = useState(false);

  // Give the user time to adjust after a missed read. Manual capture stays available.
  const scanDelay =
    status === "ready"
      ? 0
      : status === "retrying" || status === "unreadable"
        ? RETRY_DELAY_MS
        : null;
  const canCapture = scanDelay !== null || status === "modelError";
  useEffect(
    () => () => {
      cameraRequest.current?.abort();
      onOpenChange(false);
    },
    [onOpenChange],
  );

  const captureAutomatically = useEffectEvent(() => void captureBoard("auto"));
  useEffect(() => {
    if (scanDelay === null) return;
    const video = videoRef.current!;
    const { signal } = cameraRequest.current!;
    let timer: number;
    let stopped = false;
    const cancelled = () => stopped || signal.aborted || capturing.current;
    async function start() {
      const detector =
        await import("../../infrastructure/screenshot/cameraFrame.ts").catch(
          () => null,
        );
      if (cancelled()) return;
      const context = detector && frameContext(detector.PREVIEW_SIZE, true);
      if (!detector || !context) {
        setStatus("modelError");
        return;
      }
      const size = detector.PREVIEW_SIZE;
      context.imageSmoothingQuality = "high";
      const detect = detector.createBoardDetector();
      const sample = () => {
        if (cancelled()) return;
        if (document.hidden || video.readyState < video.HAVE_CURRENT_DATA) {
          setDetected(false);
        } else {
          drawFrame(video, context);
          const { data } = context.getImageData(0, 0, size, size);
          const result = detect(data, performance.now());
          setDetected(result !== "searching");
          if (result === "steady") {
            captureAutomatically();
            return;
          }
        }
        timer = window.setTimeout(sample, SAMPLE_INTERVAL_MS);
      };
      sample();
    }
    timer = window.setTimeout(start, scanDelay);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [scanDelay]);

  function closeCamera() {
    cameraRequest.current?.abort();
    dialogRef.current?.close();
    setStatus("opening");
    onOpenChange(false);
  }

  async function openCamera() {
    const video = videoRef.current!;
    const request = new AbortController();
    cameraRequest.current = request;
    capturing.current = false;
    setDetected(false);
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
      const stopTracks = () =>
        stream.getTracks().forEach((track) => track.stop());
      if (request.signal.aborted) {
        stopTracks();
        return;
      }
      video.srcObject = stream;
      request.signal.addEventListener(
        "abort",
        () => {
          stopTracks();
          video.srcObject = null;
        },
        { once: true },
      );
      stream.getVideoTracks()[0]?.addEventListener("ended", unavailable, {
        signal: request.signal,
      });
      await video.play();
      if (!request.signal.aborted) setStatus("ready");
    } catch {
      unavailable();
    }
  }

  async function captureBoard(mode: "auto" | "manual") {
    const video = videoRef.current!;
    const request = cameraRequest.current!;
    const size = Math.min(video.videoWidth, video.videoHeight);
    if (!canCapture || !size || request.signal.aborted || capturing.current)
      return;

    const context = frameContext(size);
    if (!context) {
      request.abort();
      setStatus("unavailable");
      return;
    }
    drawFrame(video, context);
    capturing.current = true;
    setStatus("capturing");
    const result =
      await import("../../infrastructure/screenshot/recognizeBoard.ts")
        .then(({ recognizePlayableBoard }) =>
          recognizePlayableBoard({ camera: context.canvas }, request.signal),
        )
        .catch(() => ({ state: "unavailable" }) as const);
    if (request.signal.aborted) return;
    capturing.current = false;
    if (result?.state !== "ready") {
      setDetected(false);
      setStatus(
        result ? "modelError" : mode === "auto" ? "retrying" : "unreadable",
      );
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
        : status === "unreadable" && !detected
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
          <p className="board-camera-instructions" aria-live="polite">
            {t(detected ? "position.camera.detected" : "position.camera.frame")}
          </p>
        )}
        <div className="board-camera-preview" hidden={status === "unavailable"}>
          <video ref={videoRef} muted playsInline aria-hidden="true" />
          {status === "opening" ? (
            <span role="status">{t("position.camera.opening")}</span>
          ) : (
            <div
              className="board-camera-guide"
              data-detected={detected}
              aria-hidden="true"
            />
          )}
        </div>
        {status !== "unavailable" && (
          <button
            type="button"
            className="new-game-button board-camera-capture"
            disabled={!canCapture}
            onClick={() => void captureBoard("manual")}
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
