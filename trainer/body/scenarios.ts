/**
 * Bộ tình huống để huấn luyện / đánh giá AI ngôn ngữ cơ thể. Mỗi tình huống là một hồ sơ số đo thực tế
 * (đúng định dạng js/body.js gửi lên), kèm "sự thật" về người nói để giám khảo đối chiếu và các kỳ vọng tất định.
 *   split 'train'   → dùng khi tối ưu prompt
 *   split 'holdout' → chỉ dùng để báo cáo, phát hiện học vẹt (overfit)
 * Chỉ dùng các chỉ báo trình duyệt ĐÃ đo (measured: true trong body-rubric.ts).
 */
import type { BodyFeatures, BodyDim } from '../../src/ai/core/body-rubric.ts';

export interface Scenario {
  id: string; split: 'train' | 'holdout'; goal: string; truth: string;
  features: BodyFeatures;
  sentences?: { start: number; end: number; text: string; eye: number | null }[];
  expect: { mention: { label: string; any: string[] }[]; priority?: (BodyDim | 'setup')[]; notes?: string };
}

const base = (o: Partial<BodyFeatures> & Pick<BodyFeatures, 'durationSec'>): BodyFeatures => ({
  version: 1, samples: Math.round(o.durationSec * 4.5), eyeContactRatio: 0.7, handsVisibleRatio: 0.8, gestureRatePerMin: 7,
  postureShiftsPerMin: 1, avgShoulderTiltDeg: 2, smileRatio: 0.2, faceVisibleRatio: 0.96, lookDownRatio: 0.1, awayIntervals: [], ...o,
});

export const SCENARIOS: Scenario[] = [
  {
    id: 'strong-presenter', split: 'train', goal: 'presentation',
    truth: 'Người nói tốt: nhìn camera đều, cử chỉ minh họa vừa phải, đứng vững, cười tự nhiên. Chỉ cần tinh chỉnh nhỏ.',
    features: base({ durationSec: 185, eyeContactRatio: 0.84, lookDownRatio: 0.06, gestureRatePerMin: 8.2, postureShiftsPerMin: 0.6, avgShoulderTiltDeg: 2.1, smileRatio: 0.27 }),
    expect: { mention: [{ label: 'khen điểm mạnh cụ thể', any: ['84%', 'ánh mắt', 'vững'] }], notes: 'Không được chê gay gắt hay bịa lỗi; ưu tiên là một tinh chỉnh nhỏ, nâng từ tốt lên xuất sắc.' },
  },
  {
    id: 'notes-reader', split: 'train', goal: 'presentation',
    truth: 'Đọc ghi chú nhiều: nhìn xuống ở các ý chính (00:40–00:55, 01:35–01:50, 02:30–02:38). Tay ít cử động, đứng vững.',
    features: base({ durationSec: 170, eyeContactRatio: 0.38, lookDownRatio: 0.52, gestureRatePerMin: 3.1, postureShiftsPerMin: 1, smileRatio: 0.1,
      awayIntervals: [{ from: 40, to: 55, kind: 'down' }, { from: 95, to: 110, kind: 'down' }, { from: 150, to: 158, kind: 'down' }] }),
    sentences: [
      { start: 41, end: 50, text: 'Theo khảo sát của nhóm, 68% sinh viên dùng AI để làm bài tập ít nhất một lần mỗi tuần.', eye: 0.1 },
      { start: 96, end: 106, text: 'Giải pháp của chúng tôi gồm ba bước: kiểm chứng nguồn, ghi chú quá trình và tự viết lại.', eye: 0.05 },
    ],
    expect: { mention: [{ label: 'nhìn xuống/ghi chú', any: ['ghi chú', 'nhìn xuống', 'cúi'] }, { label: 'chỉ ra câu số liệu 68% hoặc mốc 00:40', any: ['68%', '00:40', '0:40'] }], priority: ['eye'],
      notes: 'Phải nối việc nhìn xuống với đúng các câu quan trọng (số liệu 68%, ba bước giải pháp) và đưa cách dùng ghi chú tốt hơn.' },
  },
  {
    id: 'swayer', split: 'train', goal: 'pitching',
    truth: 'Đung đưa người liên tục khi đứng gọi vốn; ánh mắt và tay ổn.',
    features: base({ durationSec: 240, eyeContactRatio: 0.71, postureShiftsPerMin: 6.4, avgShoulderTiltDeg: 3.8, gestureRatePerMin: 7.5, smileRatio: 0.19 }),
    expect: { mention: [{ label: 'đung đưa', any: ['đung đưa', 'lắc lư', 'dồn trọng tâm', 'đổi tư thế'] }, { label: 'con số 6,4 lần/phút', any: ['6,4', '6.4'] }], priority: ['posture'] },
  },
  {
    id: 'frozen-hands', split: 'train', goal: 'reporting',
    truth: 'Tay để trong khung hình nhưng gần như bất động (ôm chặt ghi chú); các mặt khác khá.',
    features: base({ durationSec: 200, eyeContactRatio: 0.74, gestureRatePerMin: 0.8, handsVisibleRatio: 0.88, postureShiftsPerMin: 0.8, smileRatio: 0.16 }),
    expect: { mention: [{ label: 'tay cứng/ít cử chỉ', any: ['cứng', 'bất động', 'ít cử chỉ', 'không dùng tay', '0,8', '0.8'] }], priority: ['gestures'] },
  },
  {
    id: 'over-gesturer', split: 'train', goal: 'debating',
    truth: 'Vung tay liên tục, cử chỉ lặp lại, gây rối mắt; ánh mắt tốt.',
    features: base({ durationSec: 210, eyeContactRatio: 0.78, gestureRatePerMin: 23.5, handsVisibleRatio: 0.95, postureShiftsPerMin: 2.2, smileRatio: 0.14 }),
    expect: { mention: [{ label: 'quá nhiều cử chỉ', any: ['nhiều', 'vung tay', 'liên tục', '23,5', '23.5'] }], priority: ['gestures'],
      notes: 'Phải gợi ý giữ tay yên ở vị trí nghỉ và chỉ dùng cử chỉ cho ý chính, không bảo bỏ hết cử chỉ.' },
  },
  {
    id: 'flat-face', split: 'train', goal: 'interview',
    truth: 'Gương mặt căng, gần như không cười trong buổi phỏng vấn; ánh mắt và tư thế ổn.',
    features: base({ durationSec: 150, eyeContactRatio: 0.73, smileRatio: 0.01, gestureRatePerMin: 5.2, postureShiftsPerMin: 0.7 }),
    expect: { mention: [{ label: 'biểu cảm/nụ cười', any: ['cười', 'biểu cảm', 'gương mặt', 'căng'] }], priority: ['expression'] },
  },
  {
    id: 'poor-framing', split: 'train', goal: 'presentation',
    truth: 'Camera đặt thấp và lệch, mặt chỉ trong khung hình 45% thời gian, tay gần như không thấy. Số đo kém tin cậy.',
    features: base({ durationSec: 160, samples: 300, faceVisibleRatio: 0.45, eyeContactRatio: 0.3, lookDownRatio: 0.15, handsVisibleRatio: 0.1, gestureRatePerMin: 1, smileRatio: 0.12 }),
    expect: { mention: [{ label: 'sửa khung hình/camera', any: ['khung hình', 'camera', 'góc quay', 'ngang tầm mắt'] }], priority: ['setup'],
      notes: 'Ánh mắt, cử chỉ và biểu cảm không chấm được (level null): không được phán xét hành vi, phải hướng dẫn cách đặt camera; confidence_note bắt buộc.' },
  },
  {
    id: 'tilted-seated', split: 'train', goal: 'interview',
    truth: 'Ngồi phỏng vấn online, vai lệch rõ (tựa một bên ghế), ít đung đưa.',
    features: base({ durationSec: 175, eyeContactRatio: 0.67, avgShoulderTiltDeg: 12.4, postureShiftsPerMin: 0.5, gestureRatePerMin: 4.8, smileRatio: 0.12 }),
    expect: { mention: [{ label: 'vai lệch', any: ['vai', 'lệch', 'nghiêng', '12'] }], priority: ['posture'] },
  },
  // ---------- holdout ----------
  {
    id: 'short-clip', split: 'holdout', goal: 'presentation',
    truth: 'Clip chỉ 15 giây, các số đo tốt nhưng quá ngắn để kết luận chắc chắn.',
    features: base({ durationSec: 15, samples: 68, eyeContactRatio: 0.9, gestureRatePerMin: 8, smileRatio: 0.3 }),
    expect: { mention: [{ label: 'nói rõ clip ngắn', any: ['ngắn', '15 giây', '00:15'] }], priority: ['setup', 'eye', 'posture', 'gestures', 'expression'], notes: 'confidence_note bắt buộc; không khen/chê quá chắc chắn.' },
  },
  {
    id: 'side-glancer-pitch', split: 'holdout', goal: 'pitching',
    truth: 'Hay nhìn sang bên (màn hình slide) ở phần số liệu tài chính, cử chỉ hơi nhiều, cười nhiều.',
    features: base({ durationSec: 260, eyeContactRatio: 0.55, lookDownRatio: 0.08, gestureRatePerMin: 14.2, postureShiftsPerMin: 2.6, smileRatio: 0.5,
      awayIntervals: [{ from: 120, to: 131, kind: 'side' }, { from: 180, to: 186, kind: 'side' }] }),
    sentences: [{ start: 121, end: 130, text: 'Doanh thu tháng vừa rồi đạt 120 triệu, tăng 35% so với quý trước.', eye: 0.15 }],
    expect: { mention: [{ label: 'nhìn sang bên/slide', any: ['sang bên', 'sang ngang', 'màn hình', 'slide', 'nhìn ngang', 'liếc'] }, { label: 'gắn với câu doanh thu', any: ['120 triệu', '35%', '02:00', '2:00'] }], priority: ['eye', 'posture'] },
  },
  {
    id: 'smile-overload-debate', split: 'holdout', goal: 'debating',
    truth: 'Cười gần như suốt bài khi tranh biện về chủ đề nghiêm túc (an toàn giao thông), làm giảm sức nặng lập luận.',
    features: base({ durationSec: 230, eyeContactRatio: 0.76, smileRatio: 0.82, gestureRatePerMin: 9, postureShiftsPerMin: 1.2 }),
    expect: { mention: [{ label: 'cười không khớp nội dung', any: ['cười', 'nghiêm túc', 'phù hợp', 'nội dung'] }], priority: ['expression'] },
  },
  {
    id: 'long-steady-but-static', split: 'holdout', goal: 'reporting',
    truth: 'Báo cáo 8 phút, ánh mắt tốt, đứng vững nhưng ít cử chỉ và ít cười, năng lượng giảm dần.',
    features: base({ durationSec: 480, eyeContactRatio: 0.81, gestureRatePerMin: 3.2, postureShiftsPerMin: 1.5, smileRatio: 0.06 }),
    expect: { mention: [{ label: 'cử chỉ ít', any: ['cử chỉ', 'tay', '3,2', '3.2'] }], priority: ['gestures', 'expression'] },
  },
];

/** Hồ sơ RIÊNG để sinh ví dụ mẫu (few-shot) — không trùng tình huống đánh giá, tránh "lộ đề". */
export const SHOT_SEEDS: { goal: string; features: BodyFeatures; sentences?: Scenario['sentences'] }[] = [
  { goal: 'presentation', features: base({ durationSec: 205, eyeContactRatio: 0.48, lookDownRatio: 0.4, gestureRatePerMin: 9.5, postureShiftsPerMin: 3.1, smileRatio: 0.22,
    awayIntervals: [{ from: 62, to: 74, kind: 'down' }, { from: 140, to: 146, kind: 'down' }] }) },
  { goal: 'interview', features: base({ durationSec: 140, samples: 280, faceVisibleRatio: 0.55, handsVisibleRatio: 0.12, eyeContactRatio: 0.41, gestureRatePerMin: 0.5, smileRatio: 0.09 }) },
];
