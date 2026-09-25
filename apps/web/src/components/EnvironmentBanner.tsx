import { CheckIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { EnvironmentInfo } from '../api';
import { Notice } from './app';

const CAN = ['Inspect the configuration', 'Show effective settings', 'Analyse routes', 'View certificates', 'View logs'];

/** FR-404: when another system manages Nginx, say so plainly and what VNM will and won't do. */
export function EnvironmentBanner({ env }: { env: EnvironmentInfo | null | undefined }) {
  const [open, setOpen] = useState(false);
  if (!env || env.canModify) return null;
  const who = env.manager === 'panel' ? env.name ?? 'a hosting panel' : env.manager === 'docker' ? 'Docker' : 'another tool';
  return (
    <Notice tone="warning" title={`Nginx is managed by ${who}: VNM is read-only here`}>
      <p>{env.reason}</p>
      <div className="mt-2 grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
        <ul className="space-y-0.5" aria-label="VNM can">
          {CAN.map((c) => (
            <li key={c} className="flex items-center gap-1.5">
              <CheckIcon className="size-4 text-emerald-700" aria-hidden /> {c}
            </li>
          ))}
        </ul>
        <ul aria-label="VNM cannot">
          <li className="flex items-center gap-1.5">
            <XIcon className="size-4 text-red-700" aria-hidden /> Change configuration, websites or the Nginx service
          </li>
        </ul>
      </div>
      {env.evidence.length > 0 && (
        <div className="mt-2">
          <Button variant="ghost" size="sm" className="-ml-2 h-7" onClick={() => setOpen(!open)} aria-expanded={open}>
            {open ? 'Hide why' : 'Why VNM thinks so'}
          </Button>
          {open && (
            <ul className="mt-1 list-disc space-y-0.5 pl-5 font-mono text-xs break-all">
              {env.evidence.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Notice>
  );
}
