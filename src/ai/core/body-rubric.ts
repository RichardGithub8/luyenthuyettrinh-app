/**
 * Thang chấm ngôn ngữ cơ thể chuyên nghiệp (dùng chung cho sản phẩm và AI Trainer).
 *
 * Nguyên tắc: MỨC (1–5) do code tính từ số đo, để chấm nhất quán và kiểm chứng được; AI chỉ giải thích, chỉ ra
 * bằng chứng và huấn luyện. Ngưỡng dựa trên hướng dẫn huấn luyện thuyết trình phổ biến (giao tiếp bằng mắt
 * phần lớn thời gian, cử chỉ mở và vừa phải, đứng vững, biểu cảm khớp nội dung) và hiệu chỉnh cho quay webcam.
 *
 * Mỗi chỉ báo ghi rõ `measured`: true nếu trình duyệt hiện đã đo (js/body.js), false nếu là chỉ báo dự kiến
 * cho bộ đo v2. AI không được nhận xét về chỉ báo chưa đo.
 */
import type { BodyMetrics } from './body.ts';

export type BodyDim = 'eye' | 'posture' | 'gestures' | 'expression';
export const BODY_DIMS: BodyDim[] = ['eye', 'posture', 'gestures', 'expression'];

/** Số đo đầu vào: các trường của BodyMetrics + chỉ báo v2 (chưa đo thì bỏ trống). */
export type BodyFeatures = BodyMetrics & {
  selfTouchPerMin?: number;      // v2: tay chạm mặt/cổ/tóc mỗi phút (dấu hiệu bồn chồn)
  armsCrossedRatio?: number;     // v2: tỉ lệ thời gian khoanh tay / tay ôm thân (tư thế đóng)
  slouchRatio?: number;          // v2: tỉ lệ thời gian gù vai, cúi cổ so với tư thế chuẩn đầu bài
  headMotionPerMin?: number;     // v2: số lần gật/nghiêng đầu có chủ đích mỗi phút (năng lượng)
  expressionRange?: number;      // v2: 0–1, mức thay đổi biểu cảm (lông mày, miệng) trong bài
};

export interface Indicator { key: keyof BodyFeatures; vi: string; en: string; unit: string; measured: boolean }

export const RUBRIC: Record<BodyDim, { vi: string; en: string; indicators: Indicator[]; levels: Record<1 | 2 | 3 | 4 | 5, string> }> = {
  eye: {
    vi: 'Giao tiếp bằng mắt', en: 'Eye contact & camera engagement',
    indicators: [
      { key: 'eyeContactRatio', vi: 'tỉ lệ thời gian nhìn camera', en: 'share of time looking at the camera', unit: '%', measured: true },
      { key: 'lookDownRatio', vi: 'tỉ lệ nhìn xuống (ghi chú)', en: 'share of time looking down', unit: '%', measured: true },
      { key: 'awayIntervals', vi: 'các quãng rời mắt ≥ 3 giây', en: 'look-away runs of 3 s or more', unit: 'mm:ss', measured: true },
      { key: 'faceVisibleRatio', vi: 'tỉ lệ khuôn mặt trong khung hình', en: 'face in frame', unit: '%', measured: true },
    ],
    levels: {
      5: 'Nhìn camera trên 80% thời gian, chỉ liếc ghi chú ngắn khi chuyển ý; không có quãng rời mắt dài.',
      4: '65–80%: phần lớn thời gian kết nối, vài lần liếc xuống ngắn.',
      3: '50–65%: kết nối chập chờn, có quãng rời mắt 3–6 giây.',
      2: '30–50%: thường xuyên nhìn ghi chú/màn hình, người nghe thấy bị "đọc cho nghe".',
      1: 'Dưới 30%: gần như không nhìn người nghe.',
    },
  },
  posture: {
    vi: 'Tư thế và độ vững', en: 'Posture & stance stability',
    indicators: [
      { key: 'postureShiftsPerMin', vi: 'số lần đổi tư thế/đung đưa mỗi phút', en: 'posture shifts per minute', unit: '/phút', measured: true },
      { key: 'avgShoulderTiltDeg', vi: 'độ lệch vai trung bình', en: 'average shoulder tilt', unit: '°', measured: true },
      { key: 'slouchRatio', vi: 'tỉ lệ gù vai, cúi cổ', en: 'share of time slouching', unit: '%', measured: false },
      { key: 'armsCrossedRatio', vi: 'tỉ lệ khoanh tay / tư thế đóng', en: 'share of time closed posture', unit: '%', measured: false },
    ],
    levels: {
      5: 'Đứng/ngồi thẳng, vai cân (lệch ≤ 3°), gần như không đung đưa (≤ 1 lần/phút); chỉ di chuyển có chủ đích.',
      4: 'Vững, thỉnh thoảng đổi tư thế (1–2 lần/phút) hoặc vai hơi lệch (3–6°).',
      3: 'Đổi tư thế 2–4 lần/phút hoặc vai lệch 6–10°: người nghe bắt đầu để ý.',
      2: 'Đung đưa 4–7 lần/phút hoặc vai lệch rõ (> 10°): gây xao nhãng, trông thiếu tự tin.',
      1: 'Đung đưa liên tục (> 7 lần/phút) hoặc tư thế đổ hẳn sang một bên.',
    },
  },
  gestures: {
    vi: 'Cử chỉ tay', en: 'Hand gestures',
    indicators: [
      { key: 'gestureRatePerMin', vi: 'số cử chỉ mỗi phút', en: 'gestures per minute', unit: '/phút', measured: true },
      { key: 'handsVisibleRatio', vi: 'tỉ lệ thời gian tay trong khung hình', en: 'share of time hands visible', unit: '%', measured: true },
      { key: 'selfTouchPerMin', vi: 'chạm mặt/cổ/tóc mỗi phút', en: 'self-touches per minute', unit: '/phút', measured: false },
    ],
    levels: {
      5: '6–12 cử chỉ/phút, tay luôn trong khung hình, cử chỉ minh họa ý (đếm ý, chỉ số liệu, mở lòng bàn tay).',
      4: '4–6 hoặc 12–15 cử chỉ/phút: có dùng tay nhưng chưa đều.',
      3: '2–4 hoặc 15–20 cử chỉ/phút: tay hơi cứng, hoặc hơi nhiều làm rối.',
      2: 'Dưới 2 hoặc trên 20 cử chỉ/phút: gần như bất động, hoặc vung tay liên tục.',
      1: 'Không thấy cử chỉ nào trong khi tay vẫn trong khung hình (tay cứng đơ).',
    },
  },
  expression: {
    vi: 'Biểu cảm và năng lượng', en: 'Facial expression & energy',
    indicators: [
      { key: 'smileRatio', vi: 'tỉ lệ thời gian mỉm cười', en: 'share of time smiling', unit: '%', measured: true },
      { key: 'expressionRange', vi: 'mức thay đổi biểu cảm', en: 'expression range', unit: '0–1', measured: false },
      { key: 'headMotionPerMin', vi: 'gật/nghiêng đầu có chủ đích mỗi phút', en: 'purposeful head moves per minute', unit: '/phút', measured: false },
    ],
    levels: {
      5: 'Mỉm cười tự nhiên 15–45% thời gian, biểu cảm thay đổi theo nội dung; năng lượng ổn định.',
      4: 'Mỉm cười 8–15% hoặc 45–60%: thân thiện nhưng chưa linh hoạt.',
      3: 'Mỉm cười 4–8%: gương mặt khá phẳng, năng lượng trung bình.',
      2: 'Dưới 4%, hoặc cười gần như suốt bài (> 75%) không khớp nội dung nghiêm túc.',
      1: 'Không có biểu cảm, trông căng thẳng hoặc mệt mỏi suốt bài.',
    },
  },
};

const band = (v: number, cuts: [number, number, number, number]) => (v >= cuts[3] ? 5 : v >= cuts[2] ? 4 : v >= cuts[1] ? 3 : v >= cuts[0] ? 2 : 1) as 1 | 2 | 3 | 4 | 5;

/**
 * Độ tin cậy của số đo: thấp khi mặt ít khi trong khung hình hoặc quá ít mẫu. AI phải nói rõ và ưu tiên sửa khung hình.
 * Tay không thấy phần lớn thời gian → không chấm cử chỉ (level null).
 */
export function measurementConfidence(f: BodyFeatures) {
  const face = f.faceVisibleRatio ?? 1, perSec = f.samples / Math.max(1, f.durationSec);
  const reasons: string[] = [];
  if (face < 0.6) reasons.push('face_out_of_frame');
  if (perSec < 0.5 || f.samples < 20) reasons.push('few_samples');
  if (f.durationSec < 20) reasons.push('short_clip');
  return { level: reasons.length === 0 ? 'high' : reasons.includes('face_out_of_frame') || reasons.length > 1 ? 'low' : 'medium', reasons } as const;
}

/** Mức 1–5 của từng khía cạnh, tính bằng code từ số đo. null = không đủ dữ liệu để chấm khía cạnh đó. */
export function rubricLevels(f: BodyFeatures): Record<BodyDim, 1 | 2 | 3 | 4 | 5 | null> {
  const conf = measurementConfidence(f);
  const eye = conf.reasons.includes('face_out_of_frame') ? null : band(f.eyeContactRatio, [0.3, 0.5, 0.65, 0.8]);
  const sway = f.postureShiftsPerMin, tilt = f.avgShoulderTiltDeg;
  const swayLv = sway > 7 ? 1 : sway > 4 ? 2 : sway > 2 ? 3 : sway > 1 ? 4 : 5;
  const tiltLv = tilt > 15 ? 1 : tilt > 10 ? 2 : tilt > 6 ? 3 : tilt > 3 ? 4 : 5;
  let posture = Math.min(swayLv, tiltLv);
  if (f.slouchRatio != null && f.slouchRatio > 0.4) posture = Math.min(posture, 2);
  if (f.armsCrossedRatio != null && f.armsCrossedRatio > 0.3) posture = Math.min(posture, 2);
  const g = f.gestureRatePerMin;
  let gestures: 1 | 2 | 3 | 4 | 5 | null = f.handsVisibleRatio < 0.25 ? null
    : g === 0 ? 1 : g < 2 || g > 20 ? 2 : g < 4 || g > 15 ? 3 : g < 6 || g > 12 ? 4 : 5;
  if (gestures && f.selfTouchPerMin != null && f.selfTouchPerMin > 3) gestures = Math.min(gestures, 3) as 1 | 2 | 3;
  const sm = f.smileRatio;
  const expression = conf.reasons.includes('face_out_of_frame') ? null
    : sm > 0.75 ? 2 : sm >= 0.15 && sm <= 0.45 ? 5 : (sm >= 0.08 && sm < 0.15) || (sm > 0.45 && sm <= 0.6) ? 4 : sm > 0.6 ? 3 : sm >= 0.04 ? 3 : 2;
  return { eye, posture: posture as 1 | 2 | 3 | 4 | 5, gestures, expression };
}
