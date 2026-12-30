/**
 * Gemini API (Google AI Studio Free Tier — 0 VND/month) client for With Vu @AI assistant.
 * Uses native REST API with automatic model fallback so it works cleanly across free-tier updates.
 */

export const AI_MESSAGE_PREFIX = '[[WITHVU_AI]]\n';
export const AI_DISPLAY_NAME = 'Trợ lý AI';

const DEFAULT_FALLBACK_MODELS = [
  'gemini-flash-latest',
  'gemini-flash-lite-latest',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
];

const MAX_ROOM_REQUESTS_PER_MIN = 15;
const RATE_WINDOW_MS = 60_000;
const roomRequestTimestamps = new Map<string, number[]>();

export function isAiMessageContent(content: string | null | undefined): boolean {
  return typeof content === 'string' && content.startsWith(AI_MESSAGE_PREFIX);
}

export function stripAiMessagePrefix(content: string | null | undefined): string | null {
  if (typeof content !== 'string') return null;
  if (content.startsWith(AI_MESSAGE_PREFIX)) {
    return content.slice(AI_MESSAGE_PREFIX.length);
  }
  return content;
}

export function formatStoredAiContent(replyText: string): string {
  const cleaned = replyText.trim();
  const maxBodyLen = 1980 - AI_MESSAGE_PREFIX.length;
  const bounded =
    cleaned.length > maxBodyLen ? `${cleaned.slice(0, maxBodyLen - 3).trimEnd()}...` : cleaned;
  return `${AI_MESSAGE_PREFIX}${bounded}`;
}

export function checkRoomAiRateLimit(roomId: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const recent = (roomRequestTimestamps.get(roomId) ?? []).filter(
    (ts) => now - ts < RATE_WINDOW_MS
  );
  if (recent.length >= MAX_ROOM_REQUESTS_PER_MIN) {
    const oldest = recent[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((RATE_WINDOW_MS - (now - oldest)) / 1000));
    roomRequestTimestamps.set(roomId, recent);
    return { allowed: false, retryAfterSec };
  }
  recent.push(now);
  roomRequestTimestamps.set(roomId, recent);
  return { allowed: true, retryAfterSec: 0 };
}

export interface GeminiHistoryItem {
  senderName: string;
  isAi: boolean;
  text: string;
  time?: string;
}

export interface GeminiSpokenItem {
  speaker: string;
  text: string;
  time?: string;
}

export interface GeminiAskInput {
  roomName: string;
  askerName: string;
  prompt: string;
  participants: string[];
  history: GeminiHistoryItem[];
  spokenTranscript: GeminiSpokenItem[];
  image?: {
    mimeType: string;
    base64Data: string;
  } | null;
}

export type GeminiAskResult =
  | { ok: true; text: string; model: string }
  | { ok: false; status: number; error: string };

interface GeminiApiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
    finishReason?: string;
  }>;
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
}

function getCandidateModels(): string[] {
  const configured = process.env.GEMINI_MODEL?.trim();
  if (!configured) return DEFAULT_FALLBACK_MODELS;
  return [configured, ...DEFAULT_FALLBACK_MODELS.filter((m) => m !== configured)];
}

export async function askGeminiAssistant(input: GeminiAskInput): Promise<GeminiAskResult> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return {
      ok: false,
      status: 503,
      error:
        'Chưa cấu hình GEMINI_API_KEY trên máy chủ. Quản trị viên cần thêm khóa Gemini miễn phí trên Vercel để dùng @AI.',
    };
  }

  const systemInstruction = [
    `Bạn là Trợ lý AI đồng hành trong phòng gọi nhóm "${input.roomName}" của ứng dụng With Vu (nhóm bạn thân học lập trình, học tập và chơi game).`,
    'Khả năng nắm bắt ngữ cảnh:',
    '- Bạn được cung cấp danh sách thành viên đang trong phòng, lịch sử trò chuyện trong khung Chat của phiên gọi, và (nếu phòng bật Phụ đề CC) cả lời nói thực tế mọi người vừa trao đổi qua micro.',
    '- Hãy chủ động kết nối mạch trò chuyện xuyên suốt: nhớ ai đã nói/hỏi gì trước đó để trả lời tự nhiên các câu hỏi nối tiếp ("ý vừa nãy", "tóm tắt nãy giờ", "chốt lại việc cần làm", "sửa tiếp đoạn code trên").',
    'Quy tắc trả lời:',
    '- Trả lời bằng tiếng Việt tự nhiên, súc tích, đi thẳng vào trọng tâm (tối đa ~1.600 ký tự để đọc gọn trong khung chat).',
    '- Khi được nhờ tóm tắt hoặc chốt việc: trình bày theo gạch đầu dòng ngắn gọn (Chủ đề chính / Ý đã chốt / Việc cần làm theo tên từng người nếu có).',
    '- Nếu hỏi về code, lỗi bug hoặc ảnh chụp: chỉ rõ nguyên nhân và đưa ví dụ sửa ngắn bằng khối ```code```.',
    '- Không sử dụng thẻ HTML thô; chỉ dùng văn bản thuần, gạch đầu dòng và khối mã markdown đơn giản.',
    '- Nếu thông tin chưa có trong ngữ cảnh chat hay phụ đề, hãy nói thẳng ngắn gọn thay vì bịa đặt.',
  ].join('\n');

  const participantsLine =
    input.participants.length > 0
      ? `Thành viên hiện đang trong phòng (${input.participants.length}): ${input.participants.join(', ')}`
      : '';

  const spokenLines = input.spokenTranscript
    .slice(-40)
    .map((s) => `${s.time ? `[${s.time}] ` : ''}${s.speaker}: ${s.text}`)
    .join('\n');

  const contextLines = input.history
    .slice(-30)
    .map(
      (h) =>
        `${h.time ? `[${h.time}] ` : ''}${h.isAi ? '[Trợ lý AI]' : `[${h.senderName}]`}: ${h.text}`
    )
    .join('\n');

  const userParts: Array<
    { text: string } | { inline_data: { mime_type: string; data: string } }
  > = [];

  const textBlock = [
    participantsLine,
    spokenLines
      ? `--- Lời nói trao đổi qua micro trong phòng (Phụ đề trực tiếp) ---\n${spokenLines}`
      : '',
    contextLines
      ? `--- Lịch sử trò chuyện trong khung Chat của phiên gọi ---\n${contextLines}`
      : '',
    `--- Yêu cầu mới từ ${input.askerName} ---\n${input.prompt || 'Hãy phân tích và giải thích hình ảnh đính kèm giúp mình.'}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  userParts.push({ text: textBlock });

  if (input.image) {
    userParts.push({
      inline_data: {
        mime_type: input.image.mimeType,
        data: input.image.base64Data,
      },
    });
  }

  const models = getCandidateModels();
  let lastErrorStatus = 502;
  let lastErrorMessage = 'Trợ lý AI tạm thời chưa phản hồi được. Vui lòng thử lại sau ít giây.';

  for (const model of models) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 22_000);

    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          system_instruction: {
            parts: [{ text: systemInstruction }],
          },
          contents: [
            {
              role: 'user',
              parts: userParts,
            },
          ],
          generationConfig: {
            maxOutputTokens: 900,
          },
        }),
        signal: controller.signal,
      });

      clearTimeout(timeout);

      const data = (await res.json().catch(() => ({}))) as GeminiApiResponse;

      if (!res.ok) {
        if (res.status === 404) {
          // Model tag unavailable — try next fallback model
          continue;
        }
        if (res.status === 429) {
          return {
            ok: false,
            status: 429,
            error:
              'Trợ lý AI đang chạm giới hạn miễn phí tạm thời (rate limit). Hãy thử lại sau khoảng 30 giây.',
          };
        }
        if (res.status === 401 || res.status === 403) {
          return {
            ok: false,
            status: 503,
            error:
              'Khóa GEMINI_API_KEY chưa hợp lệ hoặc bị từ chối quyền. Quản trị viên vui lòng kiểm tra lại trên Vercel.',
          };
        }
        if (res.status === 503) {
          // Model overloaded temporarily — try next fallback model automatically
          lastErrorStatus = 503;
          lastErrorMessage =
            'Máy chủ Google Gemini đang quá tải tạm thời. Vui lòng thử gửi lại sau vài giây.';
          continue;
        }
        lastErrorStatus = res.status;
        lastErrorMessage =
          data.error?.message ||
          'Trợ lý AI gặp lỗi kết nối tạm thời. Vui lòng thử lại sau.';
        continue;
      }

      const text =
        data.candidates?.[0]?.content?.parts
          ?.map((p) => p.text ?? '')
          .join('')
          .trim() ?? '';

      if (text) {
        return { ok: true, text, model };
      }

      lastErrorMessage =
        'Trợ lý AI không tạo được câu trả lời phù hợp cho yêu cầu này. Hãy thử diễn đạt cụ thể hơn.';
    } catch {
      clearTimeout(timeout);
      lastErrorStatus = 504;
      lastErrorMessage = 'Trợ lý AI phản hồi quá chậm. Vui lòng thử lại sau ít giây.';
    }
  }

  return { ok: false, status: lastErrorStatus, error: lastErrorMessage };
}
