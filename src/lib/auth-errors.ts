export function mapAuthErrorToVietnamese(message: string): string {
  const lower = message.toLowerCase();

  if (lower.includes('invalid login credentials')) {
    return 'Email hoặc mật khẩu chưa chính xác.';
  }
  if (lower.includes('email not confirmed')) {
    return 'Vui lòng kiểm tra hộp thư để xác nhận email trước khi đăng nhập.';
  }
  if (lower.includes('user already registered') || lower.includes('already been registered')) {
    return 'Email này đã được đăng ký. Vui lòng đăng nhập hoặc chọn Quên mật khẩu.';
  }
  if (lower.includes('password should be at least')) {
    return 'Mật khẩu phải có ít nhất 8 ký tự.';
  }
  if (lower.includes('rate limit') || lower.includes('too many requests')) {
    return 'Bạn thao tác quá nhanh. Vui lòng chờ một lát rồi thử lại.';
  }
  if (lower.includes('network') || lower.includes('fetch')) {
    return 'Không thể kết nối máy chủ. Vui lòng kiểm tra đường truyền mạng.';
  }
  if (lower.includes('provider is not enabled') || lower.includes('unsupported provider')) {
    return 'Đăng nhập bằng Google chưa được bật trên Supabase. Quản trị viên vui lòng bật Google Provider trước.';
  }
  if (lower.includes('access_denied')) {
    return 'Bạn đã hủy quá trình đăng nhập bằng Google.';
  }
  if (lower.includes('auth_callback_failed')) {
    return 'Đăng nhập bằng Google không thành công. Vui lòng thử lại.';
  }

  return 'Đã xảy ra lỗi xác thực. Vui lòng thử lại.';
}
