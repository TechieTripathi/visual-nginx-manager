import { createContext, useContext, type ReactNode } from 'react';
import { ServerAvatar } from './app';

/** What a change on the current page would touch: always a server, sometimes one website. */
export interface WorkTarget {
  server: { id: string; name: string; host: string };
  website?: { name: string };
}

const Ctx = createContext<WorkTarget | null>(null);

export function WorkTargetProvider({ value, children }: { value: WorkTarget; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useWorkTarget = () => useContext(Ctx);

/** "Applies to" block at the top of every change dialog, so nobody applies a change to the wrong place. */
export function TargetSummary() {
  const t = useWorkTarget();
  if (!t) return null;
  return (
    <div className="flex items-center gap-3 rounded-lg border bg-muted/60 px-3 py-2.5">
      <ServerAvatar id={t.server.id} name={t.server.name} />
      <div className="min-w-0 text-sm">
        <div className="text-xs text-muted-foreground">Applies to</div>
        <div className="flex flex-wrap items-baseline gap-x-1.5 font-medium">
          <span className="break-all">{t.server.name}</span>
          <span className="font-mono text-xs font-normal text-muted-foreground">{t.server.host}</span>
          {t.website && (
            <>
              <span aria-hidden className="text-muted-foreground">
                ›
              </span>
              <span className="sr-only">website</span>
              <span className="break-all">{t.website.name}</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
