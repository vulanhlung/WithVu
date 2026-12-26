# With Vu

Ứng dụng web gọi video/thoại dành riêng cho nhóm bạn của Hoàng Vũ, hướng tới chi phí vận hành **0 đồng/tháng**.

## Công nghệ sử dụng
- **Frontend & API:** Next.js (App Router), React, TypeScript, Tailwind CSS
- **Database, Auth, Realtime & Storage:** Supabase Free Tier (PostgreSQL + RLS)
- **Media:** WebRTC P2P Mesh + On-Demand Screen Share (`720p@60fps`) + STUN công khai + TURN miễn phí dự phòng
- **Hosting & Automation:** Vercel Hobby (`sin1` Singapore) + GitHub Actions Cron (0 đồng/tháng)

## 1. Hướng dẫn cài đặt cục bộ

### Bước 1: Cài đặt thư viện
```bash
npm install
```

### Bước 2: Tạo dự án Supabase miễn phí & chạy SQL Migration
1. Truy cập [supabase.com](https://supabase.com) và tạo dự án miễn phí tại khu vực **Singapore (`ap-southeast-1`)**.
2. Vào **SQL Editor**, dán và chạy lần lượt **3 tệp**:
   - `supabase/migrations/001_initial_schema.sql`
   - `supabase/migrations/002_rls_and_storage.sql`
   - `supabase/migrations/003_room_functions.sql`
3. Vào **Authentication → Providers**:
   - Đảm bảo **Email** đang bật.
   - Bật **Google** (tạo OAuth Client ID trên Google Cloud Console, dán Redirect URI từ Supabase).
4. Vào **Authentication → URL Configuration**:
   - `Site URL`: `http://localhost:3000` (hoặc `https://with-vu.vercel.app` khi lên Production)
   - `Redirect URLs`: `http://localhost:3000/auth/callback` và `https://with-vu.vercel.app/auth/callback`

### Bước 3: Cấu hình biến môi trường
Sao chép `.env.example` thành `.env.local` và điền các khóa từ **Supabase → Project Settings → API**:
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `ADMIN_EMAIL` *(email của Hoàng Vũ — tự động cấp quyền quản trị viên duy nhất và duyệt tự động)*
- `ROOM_SECRET_ENCRYPTION_KEY` *(tạo khóa 32-byte hex bằng lệnh: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`) *
- `CRON_SECRET` *(chuỗi bí mật ngẫu nhiên dùng cho GitHub Actions gọi `/api/cron/cleanup`)*

### Bước 4: Chạy & Kiểm thử cục bộ
```bash
npm run dev
```
Kiểm tra chất lượng mã nguồn:
```bash
npm run typecheck
npm run lint
npm run test:security
npm run build
```

## 2. Triển khai Production 0 đồng/tháng (Vercel + GitHub Actions)
1. Đẩy kho mã `with-vu` lên GitHub.
2. Đăng nhập [vercel.com](https://vercel.com) (gói Hobby miễn phí), chọn **Add New Project → Import `with-vu`**.
3. Nhập toàn bộ biến môi trường giống `.env.local` (cập nhật `NEXT_PUBLIC_SITE_URL=https://<ten-mien>.vercel.app`).
4. Vào GitHub Repo → **Settings → Secrets and variables → Actions**, thêm 2 Repository Secrets:
   - `APP_URL`: `https://<ten-mien>.vercel.app`
   - `CRON_SECRET`: trùng với giá trị đã cấu hình trên Vercel
5. Workflow `.github/workflows/keep-alive-and-cleanup.yml` sẽ tự động chạy mỗi 30 phút để giữ Supabase Free luôn thức (tránh auto-pause sau 7 ngày) và dọn sạch chỗ quá hạn / phòng tạm / ảnh mồ côi.

## 3. Trạng thái hoàn thành toàn bộ 6 Sprint (V1.0)
- [x] **Sprint 1:** Nền tảng dự án, SQL Schema & RLS, Auth Email/Google/Quên mật khẩu, Màn hình chờ duyệt, Đổi hồ sơ, Giao diện Tối/Sáng `#F97316`
- [x] **Sprint 2:** 3 phòng mẫu, bố cục 4 vùng, giới hạn `6/6` (`FOR UPDATE`), Presence realtime & Bảng Quản lý của Admin
- [x] **Sprint 3:** Cuộc gọi Audio/Video WebRTC 6 người, Deafen giữ mic tắt, giảm ồn, sáng viền khi nói, giữ chỗ 30s & 5 âm báo
- [x] **Sprint 4:** Chia sẻ màn hình `720p@60fps` theo nhu cầu (`On-Demand`), bố cục video đa chế độ, Toàn màn hình & PiP
- [x] **Sprint 5:** Chat tạm đầy đủ tính năng, dán/chọn ảnh ≤ 5 MB, tự xóa 2 tầng khi trống & Phòng tạm thời bảo mật CR-01
- [x] **Sprint 6:** Tối ưu Mobile Android/iOS (`100dvh`, safe-area, touch targets), Security Headers, Automated Security Tests, CI & Cron Deploy 0đ
