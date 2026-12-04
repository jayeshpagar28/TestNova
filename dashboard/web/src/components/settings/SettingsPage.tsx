/**
 * Settings: the Claude model and effort level the AI Pipeline's agents run on, for every project of
 * this installation. The choices come from the server (server/ai-config.mjs).
 */
import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowLeft, CheckCircle2, Loader2, Menu } from 'lucide-react';
import { api, type AiSettings } from '../../data/api';
import { EASE_OUT } from '../../theme';
import { goDashboard } from '../../lib/router';
import { Card, CardTitle } from '../Card';
import { ThemeToggle } from '../ThemeToggle';

function Choice({ name, checked, disabled, onChange, title, detail }: { name: string; checked: boolean; disabled: boolean; onChange: () => void; title: string; detail: string }) {
  return (
    <label className={`flex items-start gap-2.5 rounded-xl border px-3 py-2.5 ${checked ? 'border-lilac/60 bg-lilac/10' : 'border-line'} ${disabled ? 'opacity-60' : 'cursor-pointer hover:border-line-2'}`}>
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onChange} className="mt-1 accent-[#a99cff]" />
      <span className="min-w-0">
        <span className="block text-[13px] text-ink">{title}</span>
        <span className="block break-words text-[11.5px] text-ink-3">{detail}</span>
      </span>
    </label>
  );
}

export function SettingsPage({ onMenu }: { onMenu: () => void }) {
  const [data, setData] = useState<AiSettings | null>(null);
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    // a superseded request must not undo a choice already made
    let alive = true;
    api.aiSettings().then((r) => {
      if (!alive) return;
      setData(r);
      setModel(r.settings?.model ?? '');
      setEffort(r.settings?.effort ?? '');
      if (r.settings?.problem) setError(r.settings.problem);
    }).catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, []);

  // choosing a model keeps the effort level, unless that model does not accept it
  const chooseModel = (id: string) => {
    setModel(id);
    setSaved(false);
    if (effort && !data?.models.find((m) => m.id === id)?.efforts.includes(effort)) setEffort('');
  };
  const chooseEffort = (value: string) => {
    setEffort(value);
    setSaved(false);
  };

  const save = async () => {
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const r = await api.saveAiSettings(model, effort);
      setData((d) => d && { ...d, settings: r.settings });
      setSaved(true);
    } catch (e) {
      setError(`Not saved. ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const locked = !data?.canControl || busy;
  const supported = data?.models.find((m) => m.id === model)?.efforts;
  const dirty = model !== (data?.settings?.model ?? '') || effort !== (data?.settings?.effort ?? '');

  return (
    <div className="flex flex-col gap-5">
      <motion.header initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease: EASE_OUT }} className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <button onClick={onMenu} aria-label="Open navigation" className="grid size-9 place-items-center rounded-full border border-line text-ink-2 lg:hidden"><Menu size={16} /></button>
          <button onClick={goDashboard} className="flex items-center gap-1.5 text-[13px] text-ink-2 hover:text-ink"><ArrowLeft size={14} /> Dashboard</button>
          <div className="ml-auto"><ThemeToggle /></div>
        </div>
        <div>
          <h1 className="text-[30px] font-light leading-tight tracking-[-0.01em] text-ink sm:text-[36px]">Settings</h1>
          <p className="mt-1 text-[12.5px] text-ink-2">These apply to every project in this TestNova installation, on both plans.</p>
        </div>
      </motion.header>

      {!data ? (
        !error && <p className="py-20 text-center text-[13px] text-ink-3">Loading settings…</p>
      ) : (
        <Card delay={0.1} className="p-5" label="AI Model Configuration">
          <CardTitle>AI Model Configuration</CardTitle>
          {!data.settings && (
            <p className="mt-2 text-[12.5px] text-ink-2">Nothing is saved yet, so each agent uses its own model and effort. Once you save, every agent uses your choice.</p>
          )}
          <p className="mt-3 text-[12.5px] text-ink-2">AI Provider <span className="ml-2 text-ink">{data.provider.label}</span></p>

          <fieldset className="mt-5 min-w-0">
            <legend className="text-[13.5px] text-ink">Claude Model</legend>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
              {data.models.map((m) => <Choice key={m.id} name="model" checked={model === m.id} disabled={locked} onChange={() => chooseModel(m.id)} title={m.label} detail={m.id} />)}
            </div>
          </fieldset>

          <fieldset className="mt-5 min-w-0">
            <legend className="text-[13.5px] text-ink">AI Effort Level</legend>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-5">
              {data.efforts.map((e) => <Choice key={e.value} name="effort" checked={effort === e.value} disabled={locked || Boolean(supported && !supported.includes(e.value))} onChange={() => chooseEffort(e.value)} title={e.label} detail={e.description} />)}
            </div>
          </fieldset>

          <p className="mt-4 text-[12px] text-ink-3">A running pipeline keeps the model it is using. Once it stops, Retry or Continue carries on from the unfinished stage with your saved choice, and passed stages are kept.</p>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            {data.canControl ? (
              <button onClick={save} disabled={busy || !model || !effort || !dirty} className="flex items-center gap-2 rounded-full bg-white px-4 py-2 text-[13px] font-medium text-[#111] disabled:opacity-40">
                {busy && <Loader2 size={13} className="animate-spin" />} Save Configuration
              </button>
            ) : (
              <p className="text-[12.5px] text-warn">Only the PC hosting TestNova can change these settings.</p>
            )}
            {saved && <span role="status" className="flex items-center gap-1.5 text-[12.5px] text-good"><CheckCircle2 size={14} /> Configuration saved</span>}
          </div>
        </Card>
      )}
      {error && <p role="alert" className="rounded-xl border border-bad/40 bg-bad/10 px-3 py-2 text-[12.5px] text-ink">{error}</p>}
    </div>
  );
}
