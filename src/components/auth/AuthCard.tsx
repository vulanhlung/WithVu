'use client';

import type { ReactNode } from 'react';
import { Video } from 'lucide-react';
import { ThemeToggle } from '@/components/ui/ThemeToggle';

interface AuthCardProps {
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
}

export function AuthCard({ title, subtitle, children, footer }: AuthCardProps) {
  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center bg-[var(--bg-primary)] px-4 py-10">
      <div className="fixed right-4 top-4 z-10">
        <ThemeToggle compact />
      </div>

      <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-xl shadow-black/10 sm:p-8">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F97316] text-white shadow-lg shadow-[#F97316]/25">
            <Video className="h-6 w-6" />
          </div>
          <span className="text-lg font-bold tracking-tight text-[var(--text-primary)]">
            With Vu
          </span>
          <h1 className="mt-3 text-xl font-semibold text-[var(--text-primary)]">{title}</h1>
          {subtitle && (
            <p className="mt-1.5 text-sm text-[var(--text-secondary)]">{subtitle}</p>
          )}
        </div>

        {children}

        {footer && (
          <div className="mt-6 border-t border-[var(--border-subtle)] pt-5 text-center text-sm text-[var(--text-secondary)]">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
