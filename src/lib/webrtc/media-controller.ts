/**
 * Media device controller for With Vu:
 * - Audio: Opus with noise suppression, echo cancellation, and auto gain control (REQ-036)
 * - Camera: Target 720p @ 30fps (REQ-050), OFF by default on join (REQ-051)
 */

export type MediaPermissionState = 'granted' | 'prompt' | 'denied' | 'unknown';

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone)
  );
}

export function isMobileBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

export async function getMicrophonePermissionState(): Promise<MediaPermissionState> {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) {
    return 'unknown';
  }
  try {
    const status = await navigator.permissions.query({
      name: 'microphone' as PermissionName,
    });
    if (status.state === 'granted' || status.state === 'prompt' || status.state === 'denied') {
      return status.state;
    }
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

export interface AudioAcquireResult {
  track: MediaStreamTrack | null;
  errorMessage: string | null;
  denied?: boolean;
}

export interface CameraAcquireResult {
  track: MediaStreamTrack | null;
  errorMessage: string | null;
}

export type ScreenSharePreset = 'detail' | 'motion';

export interface ScreenAcquireResult {
  stream: MediaStream | null;
  videoTrack: MediaStreamTrack | null;
  cancelled: boolean;
  errorMessage: string | null;
}

export function mapMediaErrorToVietnamese(
  err: unknown,
  kind: 'audio' | 'video' | 'screen'
): string {
  const name = err instanceof Error ? err.name : '';
  const deviceLabel =
    kind === 'audio' ? 'micro' : kind === 'video' ? 'camera' : 'chia sẻ màn hình';

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    if (isStandalonePwa()) {
      return `Ứng dụng chưa có quyền ${deviceLabel}. Hãy mở Chrome → vào with-vu-rc43.vercel.app → bấm biểu tượng cài đặt cạnh địa chỉ web → Quyền → bật ${deviceLabel}.`;
    }
    return `Trình duyệt chưa được cấp quyền ${deviceLabel}. Hãy bấm biểu tượng ổ khóa / cài đặt cạnh thanh địa chỉ để cho phép.`;
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return `Không tìm thấy thiết bị ${deviceLabel} trên máy của bạn.`;
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return `Thiết bị ${deviceLabel} đang được ứng dụng khác sử dụng.`;
  }
  return `Không thể mở ${deviceLabel}. Vui lòng kiểm tra lại thiết bị.`;
}

export async function acquireMicrophoneTrack(): Promise<AudioAcquireResult> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return {
      track: null,
      errorMessage: 'Trình duyệt hiện tại không hỗ trợ gọi thoại (cần chạy qua HTTPS hoặc localhost).',
    };
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    const track = stream.getAudioTracks()[0] ?? null;
    return { track, errorMessage: null, denied: false };
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    // Retry with minimal constraint on stricter mobile WebViews / vendor Android browsers
    if (name === 'OverconstrainedError' || name === 'TypeError') {
      try {
        const fallbackStream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: false,
        });
        const track = fallbackStream.getAudioTracks()[0] ?? null;
        return { track, errorMessage: null, denied: false };
      } catch (fallbackErr) {
        const fbName = fallbackErr instanceof Error ? fallbackErr.name : '';
        return {
          track: null,
          errorMessage: mapMediaErrorToVietnamese(fallbackErr, 'audio'),
          denied: fbName === 'NotAllowedError' || fbName === 'PermissionDeniedError',
        };
      }
    }

    return {
      track: null,
      errorMessage: mapMediaErrorToVietnamese(err, 'audio'),
      denied: name === 'NotAllowedError' || name === 'PermissionDeniedError',
    };
  }
}

export async function acquireCameraTrack(): Promise<CameraAcquireResult> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return {
      track: null,
      errorMessage: 'Trình duyệt hiện tại không hỗ trợ bật camera.',
    };
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        width: { ideal: 1280, max: 1280 },
        height: { ideal: 720, max: 720 },
        frameRate: { ideal: 30, max: 30 },
        facingMode: 'user',
      },
    });
    const track = stream.getVideoTracks()[0] ?? null;
    if (track) {
      track.contentHint = 'motion';
    }
    return { track, errorMessage: null };
  } catch (err) {
    return {
      track: null,
      errorMessage: mapMediaErrorToVietnamese(err, 'video'),
    };
  }
}

export function stopTrackSafely(track: MediaStreamTrack | null | undefined): void {
  if (!track) return;
  try {
    track.stop();
  } catch {
    // Ignore already-stopped track errors
  }
}

/**
 * Acquires screen share stream with two presets:
 * - 'detail' (default): Crisp native 1080p @ 30fps with contentHint='detail' for sharp text/code.
 * - 'motion': Smooth 720p @ 60fps with contentHint='motion' for gaming/fast video (REQ-045).
 * Works alongside an active camera track (REQ-054).
 */
export async function acquireScreenShareStream(
  preset: ScreenSharePreset = 'detail'
): Promise<ScreenAcquireResult> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getDisplayMedia) {
    return {
      stream: null,
      videoTrack: null,
      cancelled: false,
      errorMessage: 'Trình duyệt trên thiết bị này không hỗ trợ chia sẻ màn hình.',
    };
  }

  const videoConstraints: MediaTrackConstraints =
    preset === 'detail'
      ? {
          width: { ideal: 1920, max: 2560 },
          height: { ideal: 1080, max: 1440 },
          frameRate: { ideal: 30, max: 30 },
        }
      : {
          width: { ideal: 1280, max: 1920 },
          height: { ideal: 720, max: 1080 },
          frameRate: { ideal: 60, max: 60 },
        };

  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: videoConstraints,
      audio: false,
    });

    const videoTrack = stream.getVideoTracks()[0] ?? null;
    if (videoTrack) {
      videoTrack.contentHint = preset === 'detail' ? 'detail' : 'motion';
    }

    return {
      stream,
      videoTrack,
      cancelled: false,
      errorMessage: null,
    };
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'NotAllowedError' || name === 'AbortError') {
      // User dismissed the screen picker dialog — treat silently as cancel
      return {
        stream: null,
        videoTrack: null,
        cancelled: true,
        errorMessage: null,
      };
    }

    return {
      stream: null,
      videoTrack: null,
      cancelled: false,
      errorMessage: mapMediaErrorToVietnamese(err, 'screen'),
    };
  }
}

export async function applyScreenSharePresetToTrack(
  videoTrack: MediaStreamTrack | null | undefined,
  preset: ScreenSharePreset
): Promise<void> {
  if (!videoTrack || videoTrack.readyState !== 'live') return;
  videoTrack.contentHint = preset === 'detail' ? 'detail' : 'motion';
  try {
    await videoTrack.applyConstraints(
      preset === 'detail'
        ? {
            width: { ideal: 1920, max: 2560 },
            height: { ideal: 1080, max: 1440 },
            frameRate: { ideal: 30, max: 30 },
          }
        : {
            width: { ideal: 1280, max: 1920 },
            height: { ideal: 720, max: 1080 },
            frameRate: { ideal: 60, max: 60 },
          }
    );
  } catch {
    // Ignore constraint rejection on browsers with fixed display capture geometry
  }
}

export function stopStreamSafely(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  stream.getTracks().forEach((t) => stopTrackSafely(t));
}
