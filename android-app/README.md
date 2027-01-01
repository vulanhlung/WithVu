# With Vu Android (`WithVu.apk`)

Ứng dụng Android gốc bọc `https://with-vu-rc43.vercel.app` với **Android Foreground Service (`FOREGROUND_SERVICE_MICROPHONE`)** giúp giữ micro & cuộc gọi hoạt động liên tục khi chuyển sang ứng dụng khác hoặc tắt màn hình.

## Cách tải `WithVu.apk` (không cần cài Android Studio)
1. Mở GitHub repo **WithVu** → tab **Actions** → chọn workflow **Build WithVu Android APK**.
2. Bấm vào lần chạy mới nhất có dấu tick xanh → kéo xuống mục **Artifacts** → tải **`WithVu-Android-APK`** (giải nén ra file `WithVu.apk`).
3. Gửi `WithVu.apk` sang điện thoại Android và cài đặt (bật *"Cho phép cài từ nguồn này"* nếu Android hỏi).

## Hỗ trợ đăng nhập Google trong APK
* Đăng nhập bằng **Email & Mật khẩu** hoạt động ngay lập tức.
* Để dùng nút **Tiếp tục với Google** trong APK: vào **Supabase Dashboard → Authentication → URL Configuration → Redirect URLs** → thêm dòng `withvu://auth/callback` rồi bấm **Save**.

## Build thủ công bằng Android Studio (tùy chọn)
Mở thư mục `android-app/` bằng Android Studio (JDK 17, Android SDK 35) → **Build → Build Bundle(s) / APK(s) → Build APK(s)**.
