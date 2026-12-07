/**
 * Enterprise: the Android devices connected to this PC, and the device check — install the
 * project's newest APK, launch it, confirm it is open, and keep a screenshot and a recording.
 */
import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, CircleAlert, Loader2, RefreshCw, Smartphone, TriangleAlert, Video } from 'lucide-react';
import { Card, CardTitle } from '../Card';
import { androidApi, type AndroidDevice, type DeviceCheck, type Project } from '../../data/setup';

const secs = (ms: number | null) => (ms == null ? '' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

const STEP_ICON = {
  running: <Loader2 size={13} className="animate-spin text-electric" />,
  passed: <CheckCircle2 size={13} className="text-good" />,
  failed: <CircleAlert size={13} className="text-bad" />,
  warning: <TriangleAlert size={13} className="text-warn" />,
};

function CheckView({ check }: { check: DeviceCheck }) {
  const pill = check.status === 'passed' ? 'border-good/40 bg-good/10 text-good' : check.status === 'failed' ? 'border-bad/40 bg-bad/10 text-bad' : 'border-electric/40 bg-electric/10 text-electric';
  return (
    <li className="min-w-0 rounded-2xl border border-line bg-white/[0.02] p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full border px-2 py-0.5 text-[10.5px] capitalize ${pill}`}>{check.status}</span>
        <span className="text-[12.5px] text-ink">{check.install ? 'Install and launch' : 'Launch'} · {check.app.label ?? check.app.packageName} {check.app.versionName ?? ''}</span>
        <span className="text-[11.5px] text-ink-3">on {check.device.name}{check.device.androidVersion ? ` (Android ${check.device.androidVersion})` : ''} · {new Date(check.startedAt).toLocaleString()} · {check.id}</span>
      </div>
      <ol className="mt-2 flex flex-col gap-1">
        {check.steps.map((s, i) => (
          <li key={i} className="flex min-w-0 items-start gap-2 text-[12px]">
            <span className="mt-0.5 shrink-0">{STEP_ICON[s.status]}</span>
            <span className="min-w-0">
              <span className="text-ink">{s.name}</span>
              {s.ms != null && <span className="text-ink-3"> · {secs(s.ms)}</span>}
              {s.detail && <span className="block break-words text-[11.5px] text-ink-3">{s.detail}</span>}
            </span>
          </li>
        ))}
      </ol>
      {check.error && <p className="mt-2 break-words text-[12px] text-bad">{check.error}</p>}
      {check.advice && <p className="mt-1 text-[12px] text-warn">{check.advice}</p>}
      {check.evidence.length > 0 && (
        <div className="mt-3 flex flex-wrap items-start gap-3">
          {check.evidence.includes('screenshot.png') && (
            <a href={androidApi.evidence(check, 'screenshot.png')} target="_blank" rel="noreferrer" title="Open the screenshot">
              <img src={androidApi.evidence(check, 'screenshot.png')} alt={`Phone screen at the end of ${check.id}`} className="h-48 rounded-lg border border-line object-contain" />
            </a>
          )}
          {check.evidence.includes('recording.mp4') && (
            <a href={androidApi.evidence(check, 'recording.mp4')} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 rounded-full border border-line-2 px-3 py-1.5 text-[12px] text-ink-2 hover:text-ink">
              <Video size={13} /> Screen recording
            </a>
          )}
        </div>
      )}
    </li>
  );
}

export function DeviceCheckCard({ project, disabled }: { project: Project; disabled: boolean }) {
  const [devices, setDevices] = useState<AndroidDevice[] | null>(null);
  const [checks, setChecks] = useState<DeviceCheck[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [install, setInstall] = useState(true);
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const hasApk = (project.apks ?? []).length > 0;
  const running = checks.some((c) => c.status === 'running');

  const loadDevices = useCallback(async () => {
    setLoading(true);
    try {
      const r = await androidApi.devices();
      setDevices(r.devices);
      // keep the choice while it is connected; otherwise the first usable device
      setDeviceId((cur) => (r.devices.some((d) => d.id === cur && d.usable) ? cur : r.devices.find((d) => d.usable)?.id ?? ''));
    } catch (e) {
      setDevices([]);
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);
  const loadChecks = useCallback(() => androidApi.checks().then((r) => setChecks(r.checks)).catch((e: Error) => setError(e.message)), []);

  useEffect(() => {
    loadDevices();
    loadChecks();
  }, [project.id, loadDevices, loadChecks]);
  // a running check is followed until it ends
  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(loadChecks, 1500);
    return () => clearInterval(t);
  }, [running, loadChecks]);

  const start = async () => {
    setError('');
    setStarting(true);
    try {
      const c = await androidApi.start(deviceId, install);
      setChecks((list) => [c, ...list]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(false);
    }
  };

  return (
    <Card delay={0.14} className="p-5" label="Android device">
      <CardTitle right={<button onClick={loadDevices} disabled={loading} aria-label="Refresh devices" className="grid size-7 place-items-center rounded-full text-ink-3 hover:text-ink disabled:opacity-40">{loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}</button>}>
        Android device
      </CardTitle>
      <p className="mt-1 text-[12px] text-ink-3">Physical Android devices connected to this PC by USB, with USB debugging on. The device check installs the newest APK, opens it, confirms it stays open, and keeps a screenshot and a screen recording. TestNova never uninstalls an app or clears its data.</p>

      {devices === null ? (
        <p className="mt-3 text-[12px] text-ink-3">Looking for devices…</p>
      ) : devices.length === 0 ? (
        <p className="mt-3 rounded-xl border border-warn/40 bg-warn/10 px-3 py-2 text-[12px] text-ink">No Android device found. Connect the phone by USB, turn on USB debugging, accept the prompt on the phone, then refresh.</p>
      ) : (
        <fieldset disabled={disabled} className="mt-3 min-w-0">
          <legend className="sr-only">Device</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {devices.map((d) => (
              <label key={d.id} htmlFor={`device-${d.id}`} className={`flex items-start gap-3 rounded-2xl border p-3 ${!d.usable ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'} ${deviceId === d.id ? 'border-lilac/50 bg-lilac/10' : 'border-line bg-white/[0.02] hover:border-line-2'}`}>
                <input id={`device-${d.id}`} type="radio" name="device" className="mt-1 accent-[#a99cff]" checked={deviceId === d.id} disabled={!d.usable} onChange={() => setDeviceId(d.id)} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-[13px] text-ink"><Smartphone size={13} className="text-lilac" aria-hidden /> {d.name}</span>
                  <span className="mt-0.5 block break-all text-[11.5px] text-ink-3">{[d.model, d.androidVersion && `Android ${d.androidVersion}`, d.id].filter(Boolean).join(' · ')}</span>
                  {d.reason && <span className="mt-0.5 block text-[11.5px] text-warn">{d.reason}</span>}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {!disabled && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <label htmlFor="install-first" className="flex cursor-pointer items-center gap-2 text-[12.5px] text-ink-2">
            <input id="install-first" type="checkbox" className="accent-[#a99cff]" checked={install} onChange={(e) => setInstall(e.target.checked)} /> Install the newest APK first
          </label>
          <button onClick={start} disabled={!deviceId || !hasApk || running || starting} className="flex items-center gap-2 rounded-full bg-white px-4 py-2 text-[13px] font-medium text-[#111] disabled:opacity-40">
            {(starting || running) && <Loader2 size={13} className="animate-spin" />} {running ? 'Checking…' : install ? 'Install and launch' : 'Launch'}
          </button>
          {!hasApk && <span className="text-[12px] text-ink-3">Upload the APK first.</span>}
        </div>
      )}
      {error && <p role="alert" className="mt-3 rounded-xl border border-bad/40 bg-bad/10 px-3 py-2 text-[12.5px] text-ink">{error}</p>}

      {checks.length > 0 && (
        <>
          <p className="mt-5 text-[12.5px] text-ink-2">Device checks</p>
          {/* the newest in full; earlier ones one line each, opened on demand */}
          <ul className="mt-2 flex flex-col gap-2"><CheckView key={checks[0].id} check={checks[0]} /></ul>
          {checks.length > 1 && (
            <>
              <p className="mt-4 text-[12px] text-ink-3">Earlier checks</p>
              <ul className="mt-1.5 flex flex-col gap-1.5">
                {checks.slice(1, 10).map((c) => (
                  <li key={c.id} className="min-w-0">
                    <details className="group rounded-xl border border-line bg-white/[0.02]">
                      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-3 py-2 text-[12px]">
                        <span className={`rounded-full border px-2 py-0.5 text-[10.5px] capitalize ${c.status === 'passed' ? 'border-good/40 bg-good/10 text-good' : c.status === 'failed' ? 'border-bad/40 bg-bad/10 text-bad' : 'border-electric/40 bg-electric/10 text-electric'}`}>{c.status}</span>
                        <span className="text-ink-2">{c.app.label ?? c.app.packageName} {c.app.versionName ?? ''}</span>
                        <span className="text-ink-3">{new Date(c.startedAt).toLocaleString()} · {c.id}</span>
                        <span className="ml-auto text-[11.5px] text-ink-3 group-open:hidden">Show</span>
                        <span className="ml-auto hidden text-[11.5px] text-ink-3 group-open:inline">Hide</span>
                      </summary>
                      <ul className="px-2 pb-2"><CheckView check={c} /></ul>
                    </details>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </Card>
  );
}
