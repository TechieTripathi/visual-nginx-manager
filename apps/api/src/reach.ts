/**
 * Certificate spec §4: can the domain be reached on port 80 from outside? Checked from the VNM host
 * (the server itself can't see its own firewall). Any HTTP answer counts; only the failure matters.
 */
export async function reachPort80(domain: string, timeoutMs = 5000): Promise<{ ok: boolean; reason?: string }> {
  try {
    await fetch(`http://${domain}/.well-known/acme-challenge/vnm-reachability-check`, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    return { ok: true };
  } catch (e) {
    const cause = (e as { cause?: { code?: string } }).cause?.code ?? (e as Error).name;
    const reason =
      cause === 'TimeoutError' || cause === 'UND_ERR_CONNECT_TIMEOUT'
        ? 'the connection timed out (a firewall may block port 80)'
        : cause === 'ECONNREFUSED'
          ? 'the connection was refused on port 80'
          : cause === 'ENOTFOUND' || cause === 'EAI_AGAIN'
            ? 'the name could not be resolved from this computer'
            : `the connection failed (${cause})`;
    return { ok: false, reason };
  }
}
