import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'With Vu — Phòng Gọi Nhóm',
    short_name: 'With Vu',
    description:
      'Không gian gọi video, chia sẻ màn hình sắc nét, phụ đề AI và trò chuyện riêng tư của nhóm bạn Hoàng Vũ.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    display_override: ['window-controls-overlay', 'standalone'],
    background_color: '#0F1115',
    theme_color: '#0F1115',
    orientation: 'any',
    lang: 'vi',
    categories: ['communication', 'social', 'productivity'],
    icons: [
      {
        src: '/icons/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icons/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icons/icon-512-maskable.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
  };
}
