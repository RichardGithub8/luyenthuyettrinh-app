# AI Trainer: bộ phân tích ngôn ngữ cơ thể

Huấn luyện, đánh giá và tinh chỉnh AI viết nhận xét ngôn ngữ cơ thể (`src/ai/core/prompts/body-coach.ts`).
Không huấn luyện mô hình thị giác: số đo đến từ MediaPipe trên trình duyệt (`js/body.js` ở repo giao diện).
Trainer tối ưu phần **chuyển số đo thành lời huấn luyện**.

## Kiến trúc

```
src/ai/core/body-rubric.ts            Thang chấm 4 khía cạnh × 5 mức; mức do CODE tính từ số đo (nhất quán, kiểm chứng được)
src/ai/core/prompts/body-coach.ts     Prompt builder + JSON schema + luật cứng + checkBodyCoach() (kiểm tra tất định)
src/ai/core/prompts/body-coach.config.ts  PHẦN TINH CHỈNH: system prompt + ví dụ mẫu (Trainer ghi tệp này)
trainer/body/scenarios.ts             12 hồ sơ người nói (8 train, 4 holdout) + "sự thật" + kỳ vọng; 2 hồ sơ riêng để sinh ví dụ mẫu
trainer/body/agents.ts                Giám khảo (LLM-as-a-judge), Kỹ sư prompt, Tác giả ví dụ mẫu
trainer/body/run.ts                   eval · shots · tune
```

Điểm một ca = điểm giám khảo (trung bình có trọng số của 6 tiêu chí: chính xác 25%, cụ thể 20%, làm được ngay 20%,
ưu tiên đúng 15%, giọng điệu 10%, tiếng Việt 10%) trừ 1 điểm cho mỗi lỗi luật, mỗi kỳ vọng bị thiếu và nếu ưu tiên sai.
Không đọc được JSON thì 0 điểm.

## Chạy

```bash
export DEEPSEEK_API_KEY=...            # không ghi ra đĩa (huấn luyện viên = mô hình của sản phẩm)
export ANTHROPIC_API_KEY=...           # có khóa này → giám khảo mặc định là Claude Opus 5.5
npm run train:body -- eval --split all           # chấm cấu hình hiện tại (thêm --bare để chấm prompt v0)
npm run train:body -- shots --write              # sinh + kiểm định ví dụ mẫu (giữ nếu giám khảo ≥ 8,5 và 0 lỗi luật)
npm run train:body -- tune --iters 4 --target 8.7 --write   # vòng tự cải thiện, chỉ giữ ứng viên tốt hơn > 0,1
npm run typecheck:trainer
```

Đổi mô hình: `TRAINER_COACH_MODEL`, `TRAINER_JUDGE_MODEL`, `TRAINER_BASE_URL` (API tương thích OpenAI).

### Giám khảo Claude

Khi có `ANTHROPIC_API_KEY`, giám khảo, kỹ sư prompt và tác giả ví dụ mẫu chạy trên `claude-opus-5-5` (khác họ với
DeepSeek, nên bớt thiên vị cùng mô hình). Huấn luyện viên vẫn là DeepSeek để chấm đúng mô hình sản phẩm dùng.
- Ép dùng DeepSeek: `TRAINER_JUDGE_MODEL=deepseek-chat`. Mô hình Claude khác: `TRAINER_JUDGE_MODEL=claude-sonnet-5-5`.
- Độ suy nghĩ: `TRAINER_JUDGE_EFFORT` (mặc định `high`; `medium` rẻ hơn, `xhigh` kỹ hơn).
- Claude không nhận `temperature`; độ ổn định đến từ suy nghĩ thích ứng. Chạy `eval` hai lần để ước lượng nhiễu.
- Nếu Claude từ chối, máy chủ tự chuyển sang mô hình dự phòng; số lần chuyển được in cuối báo cáo.
- Điểm từ giám khảo Claude **không so sánh trực tiếp** với điểm DeepSeek ở bảng dưới: chấm lại mốc bằng
  `eval --split all` và `eval --split all --bare` trước khi tune.
Báo cáo: `trainer/body/reports/` (không đưa vào git). Một lần `tune` 1–4 vòng tốn khoảng 40–90 lượt gọi DeepSeek (vài cent).

## Kết quả lần chạy đầu (2026-11-28, DeepSeek làm cả huấn luyện viên lẫn giám khảo)

| Mốc | Điểm (12 tình huống) |
|---|---|
| v0 ban đầu | 0/10: mọi câu trả lời vượt giới hạn độ dài → phải đưa giới hạn vào luật cứng |
| v0 sau khi sửa luật cứng | 7,87 (giám khảo chưa hiệu chỉnh) |
| v1 + 1 ví dụ mẫu, quy tắc "setup" khi khung hình kém | 8,30 train, 0 lỗi luật |
| v2 sau vòng tune (giám khảo đã hiệu chỉnh) | 8,76 train · 8,48 holdout → 8,62 trên cả 12 |
| v0 chấm lại bằng giám khảo đã hiệu chỉnh | 8,61 |

Những gì Trainer phát hiện và đã sửa: thiếu giới hạn độ dài; thiếu lựa chọn ưu tiên "sửa khung hình" khi số đo kém tin
cậy; tác giả ví dụ mẫu không nhận luật cứng; giám khảo phạt nhầm vì không được xem thang chấm và đòi những điều phần mềm
không đo được.

**Hạn chế cần biết:** khi giám khảo đã hiệu chỉnh, prompt v0 và v2 ngang điểm (8,61 vs 8,62, trong biên độ nhiễu
khoảng ±0,2). Phần cải thiện thật đến từ luật cứng và thang chấm, không phải từ việc viết lại system prompt. Giám khảo
cùng họ mô hình với huấn luyện viên nên có xu hướng chấm quanh 8,5–9 (thiên vị cùng mô hình, chạm trần).
Để tiến tới chất lượng TEDx thật:
1. ~~Dùng giám khảo khác họ và mạnh hơn~~: đã có giám khảo Claude (xem trên).
2. Nhờ một huấn luyện viên thật chấm 15–20 nhận xét làm mốc hiệu chỉnh giám khảo.
3. Thay hồ sơ tổng hợp bằng số đo từ video thật (sau khi có người dùng quay video).
4. Bộ đo v2 trên trình duyệt (gù vai, khoanh tay, chạm mặt, độ biến đổi biểu cảm): thang chấm đã khai báo sẵn
   (`measured: false`); khi đo được, đổi thành `true` và thêm tình huống.
