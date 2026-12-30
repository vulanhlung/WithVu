/**
 * Deepgram Nova-3 real-time streaming client with:
 * - Cross-browser 16kHz mono Linear16 PCM downsampling (works on Chrome, Edge, Firefox, Safari)
 * - 600ms pre-speech ring buffer so waking from silence never clips opening syllables
 * - Smart 15-second silence auto-sleep (closes WebSocket during silence = 0 billed seconds!)
 * - Automatic subprotocol negotiation (['bearer', jwt] -> ['token', jwt]) and clean fallback
 */

export type DeepgramLanguage = 'multi' | 'vi' | 'en-US';
export type DeepgramStreamState = 'connecting' | 'listening' | 'sleeping' | 'stopped';

export interface DeepgramTokenPayload {
  provider: 'deepgram' | 'web-speech';
  configured: boolean;
  token?: string;
  fallbackReason?: string;
}

interface DeepgramTranscriptMessage {
  type?: string;
  is_final?: boolean;
  speech_final?: boolean;
  channel?: {
    alternatives?: Array<{
      transcript?: string;
      confidence?: number;
    }>;
  };
}

const TARGET_SAMPLE_RATE = 16_000;
const SILENCE_SLEEP_MS = 15_000;
const SPEECH_RMS_THRESHOLD = 0.004;
const MAX_PREBUFFER_BYTES = Math.round(TARGET_SAMPLE_RATE * 2 * 0.65); // ~650ms of 16kHz 16-bit PCM
const MAX_CONNECTING_BUFFER_BYTES = Math.round(TARGET_SAMPLE_RATE * 2 * 3.0); // max 3s while connecting

function computeRms(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i];
    sum += v * v;
  }
  return Math.sqrt(sum / Math.max(1, samples.length));
}

function downsampleToInt16Pcm(
  input: Float32Array,
  inputSampleRate: number,
  targetRate = TARGET_SAMPLE_RATE
): Uint8Array {
  if (inputSampleRate <= targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      const clamped = Math.max(-1, Math.min(1, input[i]));
      out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    }
    return new Uint8Array(out.buffer);
  }

  const ratio = inputSampleRate / targetRate;
  const outputLength = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outputLength);

  let offsetResult = 0;
  let offsetBuffer = 0;

  while (offsetResult < outputLength) {
    const nextOffsetBuffer = Math.min(
      input.length,
      Math.round((offsetResult + 1) * ratio)
    );
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i += 1) {
      accum += input[i];
      count += 1;
    }
    const sample = count > 0 ? accum / count : 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    out[offsetResult] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    offsetResult += 1;
    offsetBuffer = nextOffsetBuffer;
  }

  return new Uint8Array(out.buffer);
}

export class DeepgramCaptionStreamer {
  private readonly fetchToken: () => Promise<DeepgramTokenPayload>;
  private readonly onTranscript: (text: string, isFinal: boolean) => void;
  private readonly onStateChange: (state: DeepgramStreamState) => void;
  private readonly onFallback: (reason?: string) => void;

  private language: DeepgramLanguage = 'multi';
  private clonedTrack: MediaStreamTrack | null = null;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private zeroGainNode: GainNode | null = null;
  private ws: WebSocket | null = null;

  private state: DeepgramStreamState = 'stopped';
  private destroyed = false;
  private connecting = false;
  private lastSpeechAt = 0;
  private silenceTimer: number | null = null;
  private keepAliveTimer: number | null = null;

  private preBufferChunks: Uint8Array[] = [];
  private preBufferBytes = 0;
  private connectingChunks: Uint8Array[] = [];
  private connectingBytes = 0;

  constructor(options: {
    fetchToken: () => Promise<DeepgramTokenPayload>;
    onTranscript: (text: string, isFinal: boolean) => void;
    onStateChange: (state: DeepgramStreamState) => void;
    onFallback: (reason?: string) => void;
  }) {
    this.fetchToken = options.fetchToken;
    this.onTranscript = options.onTranscript;
    this.onStateChange = options.onStateChange;
    this.onFallback = options.onFallback;
  }

  async start(
    audioTrack: MediaStreamTrack,
    language: DeepgramLanguage,
    initialToken?: string
  ): Promise<void> {
    if (this.destroyed) return;
    this.language = language;
    this.lastSpeechAt = Date.now();

    try {
      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

      if (!AudioCtxCtor) {
        this.onFallback('Trình duyệt không hỗ trợ Web Audio API.');
        return;
      }

      const audioCtx = new AudioCtxCtor();
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume().catch(() => {});
      }

      const clonedTrack = audioTrack.clone();
      this.clonedTrack = clonedTrack;
      const stream = new MediaStream([clonedTrack]);
      const source = audioCtx.createMediaStreamSource(stream);
      const processor = audioCtx.createScriptProcessor(4096, 1, 1);
      const zeroGain = audioCtx.createGain();
      zeroGain.gain.value = 0;

      processor.onaudioprocess = (event) => {
        if (this.destroyed) return;
        const channelData = event.inputBuffer.getChannelData(0);
        const rms = computeRms(channelData);
        const pcm = downsampleToInt16Pcm(channelData, audioCtx.sampleRate, TARGET_SAMPLE_RATE);

        const isSpeech = rms >= SPEECH_RMS_THRESHOLD;
        if (isSpeech) {
          this.lastSpeechAt = Date.now();
        }

        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          try {
            this.ws.send(pcm);
          } catch {
            // Ignore transient send errors while closing
          }
          return;
        }

        if (this.connecting) {
          this.pushConnectingChunk(pcm);
          return;
        }

        // Sleeping mode (0 seconds billed!): maintain rolling 650ms pre-speech ring buffer
        this.pushPreBufferChunk(pcm);
        if (isSpeech && this.state === 'sleeping') {
          void this.openSocket();
        }
      };

      source.connect(processor);
      processor.connect(zeroGain);
      zeroGain.connect(audioCtx.destination);

      this.audioCtx = audioCtx;
      this.sourceNode = source;
      this.processorNode = processor;
      this.zeroGainNode = zeroGain;

      // Monitor silence every 2s so Deepgram WebSocket closes cleanly after 15s of silence
      this.silenceTimer = window.setInterval(() => {
        if (this.destroyed) return;
        if (
          this.state === 'listening' &&
          this.ws &&
          this.ws.readyState === WebSocket.OPEN &&
          Date.now() - this.lastSpeechAt >= SILENCE_SLEEP_MS
        ) {
          this.enterSleepMode();
        }
      }, 2000);

      await this.openSocket(initialToken);
    } catch {
      this.onFallback('Không thể khởi tạo luồng âm thanh cho Deepgram.');
    }
  }

  private setState(next: DeepgramStreamState): void {
    if (this.state === next) return;
    this.state = next;
    this.onStateChange(next);
  }

  private pushPreBufferChunk(chunk: Uint8Array): void {
    this.preBufferChunks.push(chunk);
    this.preBufferBytes += chunk.byteLength;
    while (this.preBufferBytes > MAX_PREBUFFER_BYTES && this.preBufferChunks.length > 0) {
      const removed = this.preBufferChunks.shift();
      if (removed) this.preBufferBytes -= removed.byteLength;
    }
  }

  private pushConnectingChunk(chunk: Uint8Array): void {
    this.connectingChunks.push(chunk);
    this.connectingBytes += chunk.byteLength;
    while (this.connectingBytes > MAX_CONNECTING_BUFFER_BYTES && this.connectingChunks.length > 0) {
      const removed = this.connectingChunks.shift();
      if (removed) this.connectingBytes -= removed.byteLength;
    }
  }

  private flushBuffersToSocket(ws: WebSocket): void {
    for (const chunk of this.preBufferChunks) {
      if (ws.readyState !== WebSocket.OPEN) break;
      ws.send(chunk);
    }
    for (const chunk of this.connectingChunks) {
      if (ws.readyState !== WebSocket.OPEN) break;
      ws.send(chunk);
    }
    this.preBufferChunks = [];
    this.preBufferBytes = 0;
    this.connectingChunks = [];
    this.connectingBytes = 0;
  }

  private buildSocketUrl(): string {
    const params = new URLSearchParams({
      model: 'nova-3',
      language: this.language,
      encoding: 'linear16',
      sample_rate: String(TARGET_SAMPLE_RATE),
      channels: '1',
      smart_format: 'true',
      punctuate: 'true',
      interim_results: 'true',
      endpointing: '300',
    });
    return `wss://api.deepgram.com/v1/listen?${params.toString()}`;
  }

  private async openSocket(prefetchedToken?: string): Promise<void> {
    if (this.destroyed || this.connecting) return;
    this.connecting = true;
    this.setState('connecting');

    let token = prefetchedToken;
    if (!token) {
      const res = await this.fetchToken();
      if (this.destroyed) {
        this.connecting = false;
        return;
      }
      if (res.provider !== 'deepgram' || !res.token) {
        this.connecting = false;
        this.stop();
        this.onFallback(res.fallbackReason);
        return;
      }
      token = res.token;
    }

    this.connectWithProtocol(token, 'bearer');
  }

  private connectWithProtocol(token: string, protocol: 'bearer' | 'token'): void {
    if (this.destroyed) {
      this.connecting = false;
      return;
    }

    const url = this.buildSocketUrl();
    let opened = false;
    let intentionalClose = false;

    const ws = new WebSocket(url, [protocol, token]);
    this.ws = ws;

    ws.onopen = () => {
      if (this.destroyed || this.ws !== ws) {
        intentionalClose = true;
        ws.close();
        return;
      }
      opened = true;
      this.connecting = false;
      this.lastSpeechAt = Date.now();
      this.setState('listening');
      this.flushBuffersToSocket(ws);

      if (this.keepAliveTimer !== null) {
        window.clearInterval(this.keepAliveTimer);
      }
      // Send lightweight KeepAlive every 8s while actively listening
      this.keepAliveTimer = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'KeepAlive' }));
        }
      }, 8000);
    };

    ws.onmessage = (event) => {
      if (this.destroyed || typeof event.data !== 'string') return;
      try {
        const msg = JSON.parse(event.data) as DeepgramTranscriptMessage;
        if (msg.type !== 'Results') return;
        const transcript = msg.channel?.alternatives?.[0]?.transcript?.trim() ?? '';
        if (!transcript) return;
        this.lastSpeechAt = Date.now();
        this.onTranscript(transcript, Boolean(msg.is_final || msg.speech_final));
      } catch {
        // Ignore non-JSON control messages
      }
    };

    ws.onerror = () => {
      // Handled in onclose so we can cleanly retry subprotocol or fall back
    };

    ws.onclose = () => {
      if (this.ws === ws) {
        this.ws = null;
      }
      if (this.keepAliveTimer !== null) {
        window.clearInterval(this.keepAliveTimer);
        this.keepAliveTimer = null;
      }
      if (this.destroyed || intentionalClose) return;

      // If handshake failed with 'bearer', try 'token' subprotocol once before falling back
      if (!opened && protocol === 'bearer') {
        this.connectWithProtocol(token, 'token');
        return;
      }

      this.connecting = false;

      if (!opened) {
        this.stop();
        this.onFallback(
          'Không mở được kết nối Deepgram Nova-3 — đã tự chuyển sang phụ đề trình duyệt.'
        );
        return;
      }

      // If an already-open socket closed cleanly (e.g., network hiccup), enter sleep so next speech reconnects
      if (this.state !== 'sleeping' && this.state !== 'stopped') {
        this.setState('sleeping');
      }
    };
  }

  private enterSleepMode(): void {
    this.setState('sleeping');
    if (this.keepAliveTimer !== null) {
      window.clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'CloseStream' }));
        }
        ws.close();
      } catch {
        // Ignore close errors
      }
    }
  }

  stop(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.connecting = false;
    this.setState('stopped');

    if (this.silenceTimer !== null) {
      window.clearInterval(this.silenceTimer);
      this.silenceTimer = null;
    }
    if (this.keepAliveTimer !== null) {
      window.clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }

    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'CloseStream' }));
        }
        ws.close();
      } catch {
        // Ignore close errors
      }
    }

    try {
      this.processorNode?.disconnect();
      this.sourceNode?.disconnect();
      this.zeroGainNode?.disconnect();
      this.clonedTrack?.stop();
      if (this.audioCtx && this.audioCtx.state !== 'closed') {
        void this.audioCtx.close();
      }
    } catch {
      // Ignore Web Audio teardown errors
    }

    this.clonedTrack = null;
    this.processorNode = null;
    this.sourceNode = null;
    this.zeroGainNode = null;
    this.audioCtx = null;
    this.preBufferChunks = [];
    this.connectingChunks = [];
    this.preBufferBytes = 0;
    this.connectingBytes = 0;
  }
}
