import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rubricLevels, measurementConfidence, type BodyFeatures } from '../src/ai/core/body-rubric.ts';
import { checkBodyCoach, buildBodyCoachMessages, parseBodyCoach, type BodyCoach } from '../src/ai/core/prompts/body-coach.ts';

const F = (o: Partial<BodyFeatures> = {}): BodyFeatures => ({ version: 1, durationSec: 180, samples: 800, eyeContactRatio: 0.7, handsVisibleRatio: 0.8, gestureRatePerMin: 7, postureShiftsPerMin: 1, avgShoulderTiltDeg: 2, smileRatio: 0.2, faceVisibleRatio: 0.95, awayIntervals: [], ...o });
const dim = (key: BodyCoach['dimensions'][number]['key'], level: number | null, evidence = '70% thời gian') => ({ key, level, headline: 'Ánh mắt ổn định', evidence, why: 'Người nghe thấy được kết nối.', fix: 'Đặt ghi chú ngay dưới camera.', drill: null });

test('thang chấm: mức theo số đo, không chấm khi thiếu dữ liệu', () => {
  assert.deepEqual(rubricLevels(F({ eyeContactRatio: 0.84, gestureRatePerMin: 8, smileRatio: 0.27, postureShiftsPerMin: 0.5 })), { eye: 5, posture: 5, gestures: 5, expression: 5 });
  assert.equal(rubricLevels(F({ eyeContactRatio: 0.38 })).eye, 2);
  assert.equal(rubricLevels(F({ postureShiftsPerMin: 6.4 })).posture, 2);
  assert.equal(rubricLevels(F({ avgShoulderTiltDeg: 12 })).posture, 2);
  assert.equal(rubricLevels(F({ gestureRatePerMin: 23 })).gestures, 2);
  assert.equal(rubricLevels(F({ smileRatio: 0.82 })).expression, 2);
  const bad = F({ faceVisibleRatio: 0.45, handsVisibleRatio: 0.1 });
  assert.deepEqual(rubricLevels(bad), { eye: null, posture: 5, gestures: null, expression: null });
  assert.equal(measurementConfidence(bad).level, 'low');
  assert.equal(measurementConfidence(F({ durationSec: 15, samples: 70 })).level, 'medium');
});

test('kiểm tra tất định bắt sai mức, thiếu số liệu, bịa mốc thời gian, thiếu ghi chú độ tin cậy', () => {
  const f = F({ eyeContactRatio: 0.38, awayIntervals: [{ from: 40, to: 55, kind: 'down' }] });
  const good: BodyCoach = {
    summary: 'Bạn nói rõ ràng nhưng nhìn ghi chú nhiều.', dimensions: [dim('eye', 2, '38% thời gian, rời mắt 00:40–00:55'), dim('posture', 5), dim('gestures', 5), dim('expression', 5)],
    top_priority: { dimension: 'eye', action: 'Nhìn camera khi nói câu số liệu.', drill: 'Đọc 3 câu, mỗi câu nhìn camera.' },
    moments: [{ from: 40, to: 55, dimension: 'eye', observation: 'Nhìn xuống ghi chú.', fix: 'Ngước lên ở câu chốt.' }], strengths: [], confidence_note: null,
  };
  assert.deepEqual(checkBodyCoach(good, f), []);
  const bad: BodyCoach = { ...good, dimensions: [dim('eye', 3, 'ánh mắt chưa tốt'), dim('posture', 5), dim('gestures', 5), dim('expression', 5)], moments: [{ ...good.moments[0]!, from: 80, to: 90 }] };
  const errs = checkBodyCoach(bad, f).join(' | ');
  assert.match(errs, /eye: level 3 ≠ rubric 2/);
  assert.match(errs, /eye: evidence has no number/);
  assert.match(errs, /moment 80-90 not in measured intervals/);
  assert.match(checkBodyCoach(good, F({ durationSec: 15, samples: 70, eyeContactRatio: 0.38, awayIntervals: [{ from: 40, to: 55, kind: 'down' }] })).join(' '), /missing confidence_note/);
});

test('prompt gồm thang chấm, luật cứng, mức đã tính và chỉ báo chưa đo', () => {
  const msgs = buildBodyCoachMessages({ features: F({ eyeContactRatio: 0.38 }), goal: 'presentation' });
  assert.match(msgs[0]!.content, /Use EXACTLY the "level"/);
  assert.match(msgs[0]!.content, /eye \(Giao tiếp bằng mắt\)/);
  assert.match(msgs.at(-1)!.content, /\[eye\] level 2 · share of time looking at the camera: 38%/);
  assert.match(msgs.at(-1)!.content, /share of time slouching: not measured/);
  assert.equal(parseBodyCoach('không phải json').ok, false);
});

test('sanitize sửa mức, bỏ mốc bịa, ghi chú độ tin cậy theo số đo', async () => {
  const { sanitizeBodyCoach } = await import('../src/ai/core/prompts/body-coach.ts');
  const f = F({ eyeContactRatio: 0.38, awayIntervals: [{ from: 40, to: 55, kind: 'down' }] });
  const out: BodyCoach = {
    summary: 's', dimensions: [dim('posture', 1), dim('eye', 4), dim('gestures', 5), dim('expression', 5)],
    top_priority: { dimension: 'eye', action: 'a', drill: 'd' },
    moments: [{ from: 40, to: 55, dimension: 'eye', observation: 'o', fix: 'f' }, { from: 99, to: 120, dimension: 'eye', observation: 'bịa', fix: 'f' }], strengths: [], confidence_note: 'không cần',
  };
  const s = sanitizeBodyCoach(out, f);
  assert.deepEqual(s.dimensions.map((d) => [d.key, d.level]), [['eye', 2], ['posture', 5], ['gestures', 5], ['expression', 5]]);
  assert.equal(s.moments.length, 1);
  assert.equal(s.confidence_note, null);
});
