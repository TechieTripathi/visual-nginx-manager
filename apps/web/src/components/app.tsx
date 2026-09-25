import { CircleAlertIcon, CircleCheckIcon, InfoIcon, TriangleAlertIcon } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

/** App-level building blocks on top of the shadcn primitives in ./ui. */

export type Tone = 'success' | 'warning' | 'danger' | 'info' | 'muted';

/** Title row of a page or section: what this is on the left, what you can do on the right. */
export function PageHeader({ title, description, actions, level = 1, className }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; level?: 1 | 2; className?: string }) {
  const H = level === 1 ? 'h1' : 'h2';
  return (
    <div className={cn('flex flex-wrap items-end justify-between gap-x-4 gap-y-3', className)}>
      <div className="min-w-0">
        <H className={cn('font-semibold tracking-tight', level === 1 ? 'text-2xl' : 'text-xl')}>{title}</H>
        {description && <div className="mt-1 text-sm text-muted-foreground">{description}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Shown where a list or page has nothing yet: say why, and offer the next step. */
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed bg-card px-6 py-10 text-center">
      <p className="font-medium">{title}</p>
      {children && <div className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">{children}</div>}
      {action && <div className="mt-4 flex justify-center gap-2">{action}</div>}
    </div>
  );
}

/** A titled card: heading and header actions on top, content below. */
export function Panel({ title, actions, children, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Card className={cn('gap-0 py-0', className)}>
      {(title || actions) && (
        <header className="flex min-h-12 items-center justify-between gap-3 border-b px-4 py-2">
          <h3 className="text-sm font-semibold">{title}</h3>
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className="p-4">{children}</div>
    </Card>
  );
}

const noticeIcon = { danger: CircleAlertIcon, warning: TriangleAlertIcon, success: CircleCheckIcon, info: InfoIcon } as const;

export function Notice({ tone = 'danger', title, children, className }: { tone?: 'danger' | 'warning' | 'success' | 'info'; title?: ReactNode; children?: ReactNode; className?: string }) {
  const I = noticeIcon[tone];
  return (
    <Alert variant={tone === 'danger' ? 'destructive' : tone} role={tone === 'danger' ? 'alert' : 'status'} className={className}>
      <I aria-hidden />
      {title && <AlertTitle>{title}</AlertTitle>}
      {children && <AlertDescription className="text-inherit">{children}</AlertDescription>}
    </Alert>
  );
}

export function ErrorText({ error }: { error: unknown }) {
  if (!error) return null;
  const details = (error as { body?: { details?: unknown } }).body?.details;
  return (
    <Notice tone="danger">
      {error instanceof Error ? error.message : String(error)}
      {Array.isArray(details) && details.length > 0 && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer select-none">Show technical details</summary>
          <ul className="mt-1 space-y-0.5 font-mono break-all">
            {details.map((d) => (
              <li key={String(d)}>{String(d)}</li>
            ))}
          </ul>
        </details>
      )}
    </Notice>
  );
}

/** Always-open dialog; the parent mounts it to open and unmounts it (via onClose) to close. */
export function Modal({ title, description, onClose, children, wide }: { title: string; description?: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  // The parent unmounts the dialog to close it, so Radix can't restore focus itself: return it to the opener.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => () => opener?.focus?.(), [opener]);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className={cn('max-h-[calc(100dvh-2rem)] overflow-y-auto', wide ? 'sm:max-w-3xl' : 'sm:max-w-lg')}>
        <DialogHeader className="pr-6 text-left">
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : <DialogDescription className="sr-only">{title}</DialogDescription>}
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

/** Label, control and hint. The label wraps the control, so clicking it focuses the control. */
export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    // The hint sits outside the <label>, so a control's accessible name is just the label.
    <div className="space-y-1.5">
      <label className="block space-y-1.5">
        <span className="text-sm leading-none font-medium">{label}</span>
        <div>{children}</div>
      </label>
      {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
    </div>
  );
}

const avatarColours = ['bg-emerald-700', 'bg-sky-700', 'bg-violet-700', 'bg-amber-700', 'bg-rose-700', 'bg-teal-700', 'bg-indigo-700', 'bg-fuchsia-700'];

/**
 * A server's initials on a colour derived from its id, so each server looks different at a glance.
 * Colour only helps; the name is always shown next to it.
 */
export function ServerAvatar({ id, name, className }: { id: string; name: string; className?: string }) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const initials = (name.match(/[a-z0-9]+/gi) ?? [name]).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('');
  return (
    <span aria-hidden className={cn('inline-flex size-8 shrink-0 items-center justify-center rounded-md text-xs font-semibold text-white', avatarColours[h % avatarColours.length], className)}>
      {initials}
    </span>
  );
}

/** Native <select> styled like the inputs (filters, compact choices). */
export const selectClass = 'h-9 rounded-md border bg-background px-2 text-sm shadow-xs focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none';

export const levelTone = { managed: 'success', partial: 'warning', readonly: 'muted' } as const;
export const levelLabel = { managed: 'Managed', partial: 'Partially managed', readonly: 'Read-only' } as const;
export const privilegeLabel: Record<string, string> = {
  root: 'Root',
  sudo: 'sudo (no password)',
  'sudo-password': 'sudo (password)',
  none: 'Read-only',
  unknown: 'Not connected yet',
};
