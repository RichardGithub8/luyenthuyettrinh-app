/**
 * Body Language: eye contact with the camera, gestures, posture and distracting movement, from browser MediaPipe
 * measurements. Facial expression (smile) is deliberately NOT scored, and nothing is inferred about personality or
 * confidence. Audio-only sessions → unavailable. Too little of the face in frame → unavailable.
 * When the body-coach LLM ran, its observations (built from the same measurements) are used as the text.
 */
import { bodyScores, type BodyMetrics } from '../body.ts';
import type { BodyCoach } from '../prompts/body-coach.ts';
import type { GroundedMoment } from '../schema.ts';
import type { Lang, Segment } from '../types.ts';
import { BODY, combine } from './config.ts';
import { MOMENT_DIMENSION, T, bySeverity, momentFinding, mmss, r1, recommendationsFrom, whereAt } from './common.ts';
import type { DimensionResult, EvidenceItem, Finding, LlmDimensionNote } from './types.ts';

export interface BodyInput {
  lang: Lang; isVideo: boolean; body: BodyMetrics | null; segments: Segment[];
  moments?: GroundedMoment[]; coach?: BodyCoach | null; note?: LlmDimensionNote | null;
}

const AWAY = { down: ['nhìn xuống', 'looking down'], side: ['nhìn sang bên', 'looking to the side'], off: ['ra khỏi khung hình', 'out of frame'] } as const;
const COACH_KEYS = { eye: 'eye', gestures: 'gesture', posture: 'posture' } as const;

export function bodyDimension(i: BodyInput): DimensionResult {
  const L = (vi: string, en: string) => T(i.lang, vi, en);
  const empty = (reason: string, summary: string): DimensionResult => ({ key: 'body', score: null, status: 'unavailable', reason, summary, strengths: [], improvements: [], recommendations: [], evidence: [], components: [], unmeasured: [] });
  if (!i.isVideo) return empty('no_video', L('Bài ghi âm không có hình nên chưa đánh giá ngôn ngữ cơ thể. Hãy quay video để được nhận xét phần này.', 'Audio-only recording, so body language was not evaluated. Record a video to get feedback here.'));
  const b = i.body;
  if (!b) return empty('no_body_metrics', L('Chưa nhận được số đo hình ảnh từ trình duyệt cho video này.', 'No video measurements were received from the browser for this recording.'));
  if (b.faceVisibleRatio != null && b.faceVisibleRatio < BODY.minFaceVisible) {
    return { ...empty('person_not_visible', L(`Khuôn mặt chỉ xuất hiện trong ${Math.round(b.faceVisibleRatio * 100)}% thời gian nên chưa đủ dữ liệu để chấm. Hãy đặt camera ngang tầm mắt, thấy rõ mặt và nửa người trên.`, `Your face was in frame only ${Math.round(b.faceVisibleRatio * 100)}% of the time, too little to score. Place the camera at eye level with your face and upper body visible.`)),
      evidence: [{ id: 'face_visible_ratio', label: L('Thời gian thấy mặt trong khung', 'Face in frame'), value: Math.round(b.faceVisibleRatio * 100), unit: '%' }] };
  }
  const s = bodyScores(b), C = BODY;
  const components = [
    { id: 'eye', score: s.eye, weight: C.weights.eye },
    { id: 'gesture', score: s.gesture, weight: C.weights.gesture },
    { id: 'posture', score: s.posture, weight: C.weights.posture },
  ];
  const coach = i.coach ?? null;
  const coachFor = (k: keyof typeof COACH_KEYS) => coach?.dimensions.find((d) => d.key === k) ?? null;
  const findings: Finding[] = [];
  const away = [...(b.awayIntervals ?? [])].sort((a, z) => (z.to - z.from) - (a.to - a.from));

  // Eye contact
  if (b.eyeContactRatio < C.eyeGood || (b.lookDownRatio ?? 0) > C.lookDownBad) {
    const c = coachFor('eye'), w = away[0], pct = Math.round(b.eyeContactRatio * 100);
    findings.push({
      code: 'eye_contact', source: c ? 'body_coach' : 'metric', severity: Math.min(0.9, Math.max(0.35, (100 - s.eye) / 60)),
      what: c?.headline || L(`Nhìn vào camera ${pct}% thời gian (nên trên ${Math.round(C.eyeGood * 100)}%)${w ? `; lâu nhất ${AWAY[w.kind][0]} ${r1(w.to - w.from)} giây lúc ${mmss(w.from)}` : ''}.`, `Looked at the camera ${pct}% of the time (aim for over ${Math.round(C.eyeGood * 100)}%)${w ? `; longest ${AWAY[w.kind][1]} for ${r1(w.to - w.from)}s at ${mmss(w.from)}` : ''}.`),
      where: w ? whereAt(i.segments, w.from, w.to) : { start_sec: null, end_sec: null, quote: null },
      why: c?.why || L('Khi mắt rời khỏi camera, người xem cảm thấy bạn không nói với họ và ý quan trọng dễ bị bỏ qua.', 'When your eyes leave the camera, viewers feel you are not talking to them and key points get lost.'),
      how: c?.fix || L('Đặt ghi chú ngay cạnh camera, nhìn vào ống kính khi nói câu mở đầu, con số và câu kết.', 'Put your notes right next to the camera and look into the lens for your opening line, numbers and closing.'),
      drill: c?.drill ?? null,
    });
  }
  // Gestures
  if (b.gestureRatePerMin < C.gesturesPerMin.low || b.gestureRatePerMin > C.gesturesPerMin.high) {
    const c = coachFor('gestures'), low = b.gestureRatePerMin < C.gesturesPerMin.low;
    findings.push({
      code: low ? 'gesture_low' : 'gesture_high', source: c ? 'body_coach' : 'metric', severity: Math.min(0.7, Math.max(0.3, (100 - s.gesture) / 70)),
      what: c?.headline || (low ? L(`Ít cử chỉ tay: ${r1(b.gestureRatePerMin)} lần/phút; tay xuất hiện trong khung ${Math.round(b.handsVisibleRatio * 100)}% thời gian.`, `Few hand gestures: ${r1(b.gestureRatePerMin)} per minute; hands in frame ${Math.round(b.handsVisibleRatio * 100)}% of the time.`)
        : L(`Cử chỉ tay rất dày: ${r1(b.gestureRatePerMin)} lần/phút.`, `Very frequent hand movement: ${r1(b.gestureRatePerMin)} per minute.`)),
      where: { start_sec: null, end_sec: null, quote: null },
      why: c?.why || (low ? L('Cử chỉ minh họa giúp người xem theo dõi các ý bạn liệt kê và so sánh.', 'Illustrative gestures help viewers follow points you list or compare.')
        : L('Tay chuyển động liên tục làm người xem phân tâm khỏi lời nói.', 'Constant hand movement distracts viewers from what you say.')),
      how: c?.fix || (low ? L('Giữ tay trong khung hình, ngang bụng; dùng ngón tay đếm khi liệt kê ý.', 'Keep your hands in frame at waist height; count on your fingers when listing points.')
        : L('Chỉ dùng cử chỉ ở ý chính; giữa các ý, để tay nghỉ ở tư thế trung tính.', 'Save gestures for key points; rest your hands in a neutral position between them.')),
      drill: c?.drill ?? null,
    });
  }
  // Posture / distracting movement
  if (b.postureShiftsPerMin > C.postureShiftsPerMin || b.avgShoulderTiltDeg > 8) {
    const c = coachFor('posture');
    findings.push({
      code: 'posture_movement', source: c ? 'body_coach' : 'metric', severity: Math.min(0.7, Math.max(0.3, (100 - s.posture) / 70)),
      what: c?.headline || L(`Thay đổi tư thế ${r1(b.postureShiftsPerMin)} lần/phút, vai nghiêng trung bình ${r1(b.avgShoulderTiltDeg)}°.`, `Posture shifts ${r1(b.postureShiftsPerMin)} times per minute; average shoulder tilt ${r1(b.avgShoulderTiltDeg)}°.`),
      where: { start_sec: null, end_sec: null, quote: null },
      why: c?.why || L('Lắc lư hay đổi tư thế liên tục kéo mắt người xem khỏi nội dung.', 'Swaying or constant shifting pulls viewers\' attention away from your content.'),
      how: c?.fix || L('Đứng hoặc ngồi thẳng, hai vai ngang; chỉ di chuyển khi chuyển sang ý mới.', 'Sit or stand straight with level shoulders; move only when you change to a new point.'),
      drill: c?.drill ?? null,
    });
  }
  // Timestamped body-coach moments (expression excluded) and scoring-LLM body moments.
  (coach?.moments ?? []).filter((x) => x.dimension !== 'expression').slice(0, 4).forEach((x, k) => findings.push({
    source: 'body_coach', severity: Math.max(0.3, 0.55 - k * 0.05), what: x.observation, why: '', how: x.fix, drill: null, where: whereAt(i.segments, x.from, x.to),
  }));
  (i.moments ?? []).filter((x) => MOMENT_DIMENSION[x.type] === 'body').forEach((x, k) => findings.push(momentFinding(x, k)));
  const improvements = findings.sort(bySeverity);

  const evidence: EvidenceItem[] = [
    { id: 'eye_contact_ratio', label: L('Nhìn vào camera', 'Looking at the camera'), value: Math.round(b.eyeContactRatio * 100), unit: '%' },
    ...(b.lookDownRatio != null ? [{ id: 'look_down_ratio', label: L('Nhìn xuống', 'Looking down'), value: Math.round(b.lookDownRatio * 100), unit: '%' }] : []),
    ...(b.faceVisibleRatio != null ? [{ id: 'face_visible_ratio', label: L('Thấy mặt trong khung', 'Face in frame'), value: Math.round(b.faceVisibleRatio * 100), unit: '%' }] : []),
    { id: 'gestures_per_min', label: L('Cử chỉ tay mỗi phút', 'Gestures per minute'), value: r1(b.gestureRatePerMin), unit: '/min' },
    { id: 'hands_visible_ratio', label: L('Tay trong khung hình', 'Hands in frame'), value: Math.round(b.handsVisibleRatio * 100), unit: '%' },
    { id: 'posture_shifts_per_min', label: L('Đổi tư thế mỗi phút', 'Posture shifts per minute'), value: r1(b.postureShiftsPerMin), unit: '/min' },
    { id: 'shoulder_tilt_deg', label: L('Độ nghiêng vai trung bình', 'Average shoulder tilt'), value: r1(b.avgShoulderTiltDeg), unit: '°' },
    ...away.slice(0, 5).sort((a, z) => a.from - z.from).map((a) => ({ id: 'look_away', label: L(`Rời mắt (${AWAY[a.kind][0]})`, `Looked away (${AWAY[a.kind][1]})`), value: r1(a.to - a.from), unit: 's', start_sec: r1(a.from), end_sec: r1(a.to) })),
  ];
  const strengths: string[] = [...(i.note?.strengths ?? []), ...(coach?.strengths ?? [])].filter(Boolean);
  if (strengths.length < 3 && b.eyeContactRatio >= C.eyeGood) strengths.push(L(`Giữ ánh mắt với camera ${Math.round(b.eyeContactRatio * 100)}% thời gian.`, `Kept eye contact with the camera ${Math.round(b.eyeContactRatio * 100)}% of the time.`));
  if (strengths.length < 3 && b.postureShiftsPerMin <= C.postureShiftsPerMin) strengths.push(L('Tư thế ổn định, ít cử động thừa.', 'Steady posture with little distracting movement.'));

  return {
    key: 'body', score: combine(components), status: 'ok', reason: null,
    summary: i.note?.summary?.trim() || coach?.summary || L(`Nhìn camera ${Math.round(b.eyeContactRatio * 100)}% thời gian, ${r1(b.gestureRatePerMin)} cử chỉ/phút, ${r1(b.postureShiftsPerMin)} lần đổi tư thế/phút.`, `Camera eye contact ${Math.round(b.eyeContactRatio * 100)}% of the time, ${r1(b.gestureRatePerMin)} gestures/min, ${r1(b.postureShiftsPerMin)} posture shifts/min.`),
    strengths: [...new Set(strengths)].slice(0, 3), improvements, recommendations: recommendationsFrom(improvements), evidence, components, unmeasured: [],
  };
}
