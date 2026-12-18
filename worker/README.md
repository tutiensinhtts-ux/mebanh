# Máy chủ nhận đơn Mê Bánh

Nhận đơn từ https://mebanh.vn → gửi vào nhóm Telegram của quán.

Biến cần đặt trong Cloudflare (Workers → mebanh-order → Settings → Variables and Secrets), cả 3 để loại **Secret**:
- `TELEGRAM_BOT_TOKEN` – mã bot từ @BotFather
- `TELEGRAM_CHAT_ID` – ID nhóm (gõ `/id` trong nhóm sau khi thêm bot)
- `WEBHOOK_SECRET` – chuỗi ngẫu nhiên

Sau khi đặt biến: mở `https://mebanh.vn/api/setup?key=<WEBHOOK_SECRET>` một lần để nối nút bấm Telegram.
Lệnh trong nhóm: `/id` xem ID nhóm, `/test` gửi đơn thử.
