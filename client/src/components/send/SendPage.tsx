import { useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  createDrafts, createPost, fetchMarkers, fetchPostStatus, fetchPosts, fetchPreview, fetchRecipients,
  icsUrl, logPrinted, printUrl, saveMarkers,
} from '../../api/posts';
import type { DayMarker, DraftsResult, MarkerKind, PostRecipient, PostStatus, SchedulePost, SendKind } from '../../types';

// Shared palette: primary #1f4fd6; warning #7a4a00 on #fff7e6; posted box #fff8d6 / #c9a800
const btnPrimary = 'inline-flex items-center justify-center min-h-[44px] px-4 rounded-md text-sm font-semibold text-white bg-[#1f4fd6] hover:bg-[#1a43b8] disabled:opacity-50 disabled:cursor-not-allowed';
const btnSecondary = 'inline-flex items-center justify-center min-h-[44px] px-4 rounded-md text-sm font-semibold border border-gray-300 bg-white text-gray-800 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed';
const card = 'bg-white rounded-lg border border-gray-200 p-4';
const labelCls = 'block text-sm font-medium text-gray-700 mb-1';
const inputCls = 'w-full min-h-[44px] px-3 rounded-md border border-gray-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#1f4fd6]';

function postedLine(p: SchedulePost): string {
  return `Posted ${format(new Date(p.posted_at), 'MM/dd/yyyy')} · ${p.initials} · v${p.version}`;
}

function PostedBox({ post }: { post: SchedulePost }) {
  return (
    <div className="inline-block px-3 py-2 text-sm font-bold text-gray-900 border-2 border-[#c9a800] bg-[#fff8d6]">
      {postedLine(post)}
    </div>
  );
}

function Warn({ children }: { children: ReactNode }) {
  return <span className="inline-block px-2 py-0.5 rounded text-xs font-semibold text-[#7a4a00] bg-[#fff7e6] border border-[#f0d9a8]">{children}</span>;
}

// ─── Post panel ───

function PostPanel({ month, status }: { month: string; status: PostStatus | undefined }) {
  const qc = useQueryClient();
  const latest = status?.latest ?? null;
  const [initials, setInitials] = useState(latest?.initials ?? '');
  const [notes, setNotes] = useState(latest?.notes ?? '');
  const valid = /^[A-Za-z]{1,4}$/.test(initials.trim());
  const changed = status?.changedSinceLatest.length ?? 0;

  const post = useMutation({
    mutationFn: () => createPost({ month, initials: initials.trim(), notes }),
    onSuccess: (p) => {
      toast.success(`Posted v${p.version} — ${p.changedEmployeeIds.length} ${p.changedEmployeeIds.length === 1 ? 'person' : 'people'} changed`);
      qc.invalidateQueries({ queryKey: ['posts', month] });
      qc.invalidateQueries({ queryKey: ['post-status', month] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <section className={card} aria-labelledby="post-heading">
      <h2 id="post-heading" className="text-base font-semibold text-gray-900 mb-3">Post this month</h2>
      {latest ? (
        <div className="mb-3 space-y-2">
          <PostedBox post={latest} />
          <p className="text-sm">
            {changed > 0
              ? <Warn>{changed} {changed === 1 ? 'person' : 'people'} changed since v{latest.version}</Warn>
              : <span className="text-gray-600">No changes since v{latest.version}.</span>}
          </p>
        </div>
      ) : (
        <p className="text-sm text-gray-600 mb-3">This month has not been posted yet.</p>
      )}
      <div className="grid grid-cols-[8rem_1fr] gap-3 items-start">
        <div>
          <label htmlFor="post-initials" className={labelCls}>Your initials</label>
          <input
            id="post-initials" className={inputCls + ' uppercase'} maxLength={4} value={initials}
            onChange={e => setInitials(e.target.value.replace(/[^A-Za-z]/g, ''))} autoComplete="off"
          />
        </div>
        <div>
          <label htmlFor="post-notes" className={labelCls}>Notes and comments <span className="font-normal text-gray-500">(included in every e-mail)</span></label>
          <textarea id="post-notes" className={inputCls + ' py-2 min-h-[88px]'} value={notes} maxLength={2000} onChange={e => setNotes(e.target.value)} />
        </div>
      </div>
      <div className="mt-3">
        <button type="button" className={btnPrimary} disabled={!valid || post.isPending} onClick={() => post.mutate()}>
          {post.isPending ? 'Posting…' : `Post version ${status?.nextVersion ?? 1}`}
        </button>
        {!valid && <span className="ml-3 text-xs text-gray-600">Enter 1–4 letters to post.</span>}
      </div>
    </section>
  );
}

// ─── Recipients ───

function lastSentText(r: PostRecipient): string {
  if (!r.lastSent) return '—';
  const how = r.lastSent.channel === 'eml' ? 'Outlook draft' : 'Printed';
  const what = r.lastSent.kind === 'changes' ? ' (changes)' : '';
  return `v${r.lastSent.version} · ${how}${what} · ${format(new Date(r.lastSent.at), 'MM/dd h:mm a')}`;
}

function CopyButton({ text }: { text: string }) {
  return (
    <button
      type="button" className={btnSecondary + ' !min-h-[36px] !px-3'}
      onClick={() => navigator.clipboard.writeText(text).then(() => toast.success('Copied'), () => toast.error('Copy failed'))}
    >
      Copy
    </button>
  );
}

function DraftsPanel({ result, onClose }: { result: DraftsResult; onClose: () => void }) {
  return (
    <div className="mt-4 rounded-md border border-gray-200 bg-gray-50 p-3 text-sm" role="status">
      <div className="flex items-center justify-between gap-2 mb-2">
        <strong>{result.written.length} draft{result.written.length === 1 ? '' : 's'} written</strong>
        <button type="button" className={btnSecondary + ' !min-h-[36px] !px-3'} onClick={onClose}>Dismiss</button>
      </div>
      <p className="text-gray-700 mb-1">Open this folder in File Explorer and double-click each file. Outlook opens it as an unsent draft — check it, then press Send.</p>
      <div className="flex items-center gap-2 mb-2">
        <code className="flex-1 break-all bg-white border border-gray-200 rounded px-2 py-1 text-xs">{result.outDir}</code>
        <CopyButton text={result.outDir} />
      </div>
      {result.written.length > 0 && (
        <ul className="max-h-40 overflow-auto text-xs text-gray-700 space-y-0.5 mb-2">
          {result.written.map(w => <li key={w.employeeId} className="break-all">{w.path}</li>)}
        </ul>
      )}
      {result.skippedNoEmail.length > 0 && (
        <p className="text-xs"><Warn>No email</Warn> {result.skippedNoEmail.map(s => s.name).join(', ')} — use “Print pages” instead.</p>
      )}
      {result.skippedUnchanged.length > 0 && (
        <p className="text-xs text-gray-600 mt-1">Unchanged, skipped: {result.skippedUnchanged.map(s => s.name).join(', ')}</p>
      )}
    </div>
  );
}

function RecipientsPanel({ post, recipients, checked, setChecked, previewId, setPreviewId }: {
  post: SchedulePost;
  recipients: PostRecipient[];
  checked: Set<number>;
  setChecked: (s: Set<number>) => void;
  previewId: number | null;
  setPreviewId: (id: number) => void;
}) {
  const qc = useQueryClient();
  const [result, setResult] = useState<DraftsResult | null>(null);
  const sel = recipients.filter(r => checked.has(r.id));
  const fullIds = sel.filter(r => r.hasEmail).map(r => r.id);
  const changeIds = sel.filter(r => r.hasEmail && r.changed).map(r => r.id);
  const printIds = sel.filter(r => !r.hasEmail).map(r => r.id);
  const allChecked = recipients.length > 0 && sel.length === recipients.length;

  const drafts = useMutation({
    mutationFn: ({ kind, ids }: { kind: SendKind; ids: number[] }) => createDrafts(post.id, { kind, employeeIds: ids }),
    onSuccess: (r) => {
      setResult(r);
      toast.success(`${r.written.length} Outlook draft${r.written.length === 1 ? '' : 's'} created`);
      qc.invalidateQueries({ queryKey: ['recipients', post.id] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const print = () => {
    window.open(printUrl(post.id, printIds), '_blank');
    logPrinted(post.id, printIds)
      .then(() => qc.invalidateQueries({ queryKey: ['recipients', post.id] }))
      .catch((e: Error) => toast.error(e.message));
  };

  const toggle = (id: number) => {
    const next = new Set(checked);
    if (next.has(id)) next.delete(id); else next.add(id);
    setChecked(next);
  };

  return (
    <section className={card} aria-labelledby="recipients-heading">
      <div className="flex items-baseline justify-between mb-2">
        <h2 id="recipients-heading" className="text-base font-semibold text-gray-900">Recipients for v{post.version}</h2>
        <span className="text-xs text-gray-600">{sel.length} of {recipients.length} selected</span>
      </div>
      <div className="overflow-auto max-h-[420px] border border-gray-200 rounded">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 sticky top-0">
            <tr className="text-left text-xs text-gray-600">
              <th className="w-11 p-0">
                <label className="flex items-center justify-center w-11 h-11 cursor-pointer">
                  <input type="checkbox" className="w-4 h-4" checked={allChecked} aria-label="Select everyone"
                    onChange={() => setChecked(allChecked ? new Set() : new Set(recipients.map(r => r.id)))} />
                </label>
              </th>
              <th className="py-2 pr-2">Name</th>
              <th className="py-2 pr-2">Email</th>
              <th className="py-2 pr-2">Changed</th>
              <th className="py-2 pr-2">Last sent</th>
            </tr>
          </thead>
          <tbody>
            {recipients.map(r => (
              <tr key={r.id} className={`border-t border-gray-100 ${previewId === r.id ? 'bg-[#eef2fd]' : ''}`}>
                <td className="p-0">
                  <label className="flex items-center justify-center w-11 h-11 cursor-pointer">
                    <input type="checkbox" className="w-4 h-4" checked={checked.has(r.id)} onChange={() => toggle(r.id)} aria-label={`Select ${r.name}`} />
                  </label>
                </td>
                <td className="py-1 pr-2">
                  <button type="button" className="min-h-[44px] text-left font-medium text-[#1f4fd6] hover:underline" onClick={() => setPreviewId(r.id)}>
                    {r.name}
                  </button>
                  <div className="text-xs text-gray-500">{r.shifts} shift{r.shifts === 1 ? '' : 's'}</div>
                </td>
                <td className="py-1 pr-2 text-xs break-all">{r.email ?? <Warn>No email — print instead</Warn>}</td>
                <td className="py-1 pr-2">{r.changed && <span className="inline-block px-2 py-0.5 rounded text-xs font-semibold text-white bg-[#1f4fd6]">Changed</span>}</td>
                <td className="py-1 pr-2 text-xs text-gray-600">{lastSentText(r)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap gap-2 mt-3">
        <button type="button" className={btnPrimary} disabled={!fullIds.length || drafts.isPending} onClick={() => drafts.mutate({ kind: 'full', ids: fullIds })}>
          Create Outlook drafts ({fullIds.length})
        </button>
        <button type="button" className={btnSecondary} disabled={!changeIds.length || drafts.isPending} onClick={() => drafts.mutate({ kind: 'changes', ids: changeIds })}>
          Changes only ({changeIds.length})
        </button>
        <button type="button" className={btnSecondary} disabled={!printIds.length} onClick={print}>
          Print pages for people without email ({printIds.length})
        </button>
      </div>
      {result && <DraftsPanel result={result} onClose={() => setResult(null)} />}
    </section>
  );
}

// ─── Preview ───

function PreviewPanel({ post, recipients, previewId, setPreviewId }: {
  post: SchedulePost;
  recipients: PostRecipient[];
  previewId: number | null;
  setPreviewId: (id: number) => void;
}) {
  const [kind, setKind] = useState<SendKind>('full');
  const idx = Math.max(0, recipients.findIndex(r => r.id === previewId));
  const person = recipients[idx];
  const { data, isLoading, error } = useQuery({
    queryKey: ['preview', post.id, person?.id, kind],
    queryFn: () => fetchPreview(post.id, person!.id, kind),
    enabled: !!person,
  });
  const step = (d: number) => {
    if (!recipients.length) return;
    setPreviewId(recipients[(idx + d + recipients.length) % recipients.length].id);
  };

  return (
    <section className={card + ' flex flex-col'} aria-labelledby="preview-heading">
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <h2 id="preview-heading" className="text-base font-semibold text-gray-900 mr-auto">Preview</h2>
        <div role="group" aria-label="Message type" className="inline-flex rounded-md border border-gray-300 overflow-hidden">
          {(['full', 'changes'] as const).map(k => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}
              className={`min-h-[44px] px-3 text-sm font-medium ${kind === k ? 'bg-[#1f4fd6] text-white' : 'bg-white text-gray-800 hover:bg-gray-50'}`}>
              {k === 'full' ? 'Full schedule' : 'Changes only'}
            </button>
          ))}
        </div>
        <button type="button" className={btnSecondary + ' !px-3'} onClick={() => step(-1)} aria-label="Previous person">‹</button>
        <span className="text-sm text-gray-700 min-w-[7rem] text-center">{person ? `${person.name} (${idx + 1}/${recipients.length})` : '—'}</span>
        <button type="button" className={btnSecondary + ' !px-3'} onClick={() => step(1)} aria-label="Next person">›</button>
      </div>
      {person && (
        <div className="text-sm mb-2 space-y-1">
          <div><span className="text-gray-600">To: </span>{person.email ?? <Warn>No email — print instead</Warn>}</div>
          <div><span className="text-gray-600">Subject: </span><strong>{data?.subject ?? '…'}</strong></div>
          <a className="inline-flex items-center min-h-[44px] text-[#1f4fd6] underline text-sm" href={icsUrl(post.id, person.id, kind)} download>
            Download calendar file (.ics)
          </a>
        </div>
      )}
      {error && <p className="text-sm text-red-700">{(error as Error).message}</p>}
      {isLoading && <p className="text-sm text-gray-600">Loading preview…</p>}
      {data && (
        <iframe title={`E-mail preview for ${person?.name}`} sandbox="" srcDoc={data.html}
          className="w-full flex-1 min-h-[640px] border border-gray-200 rounded bg-white" />
      )}
    </section>
  );
}

// ─── Markers ───

const KIND_LABEL: Record<MarkerKind, string> = { attest: 'Attest (weekend)', flag: 'Flag (e.g. payday)', holiday: 'Holiday ✱' };

function MarkersEditor({ month, initial }: { month: string; initial: DayMarker[] }) {
  const qc = useQueryClient();
  const [rows, setRows] = useState<DayMarker[]>(initial);
  const [y, m] = month.split('-').map(Number);
  const min = `${month}-01`;
  const max = `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
  const save = useMutation({
    mutationFn: () => saveMarkers(month, rows.filter(r => r.date)),
    onSuccess: () => {
      toast.success('Markers saved');
      qc.invalidateQueries({ queryKey: ['markers', month] });
      qc.invalidateQueries({ queryKey: ['post-status', month] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const update = (i: number, patch: Partial<DayMarker>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <section className={card} aria-labelledby="markers-heading">
      <h2 id="markers-heading" className="text-base font-semibold text-gray-900 mb-1">Markers above dates</h2>
      <p className="text-xs text-gray-600 mb-3">Shown on the printed sheet and in e-mails. Saved markers are included in the next posted version.</p>
      {rows.length === 0 && <p className="text-sm text-gray-600 mb-2">No markers this month.</p>}
      <ul className="space-y-2">
        {rows.map((r, i) => (
          <li key={i} className="grid grid-cols-[10rem_11rem_1fr_auto] gap-2 items-end">
            <div>
              <label className={labelCls} htmlFor={`mk-date-${i}`}>Date</label>
              <input id={`mk-date-${i}`} type="date" className={inputCls} min={min} max={max} value={r.date} onChange={e => update(i, { date: e.target.value })} />
            </div>
            <div>
              <label className={labelCls} htmlFor={`mk-kind-${i}`}>Kind</label>
              <select id={`mk-kind-${i}`} className={inputCls} value={r.kind} onChange={e => update(i, { kind: e.target.value as MarkerKind })}>
                {(Object.keys(KIND_LABEL) as MarkerKind[]).map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
              </select>
            </div>
            <div>
              <label className={labelCls} htmlFor={`mk-label-${i}`}>Label</label>
              <input id={`mk-label-${i}`} className={inputCls} maxLength={60} value={r.label ?? ''} onChange={e => update(i, { label: e.target.value })} />
            </div>
            <button type="button" className={btnSecondary} onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={`Remove marker ${i + 1}`}>Remove</button>
          </li>
        ))}
      </ul>
      <div className="flex gap-2 mt-3">
        <button type="button" className={btnSecondary} onClick={() => setRows([...rows, { date: min, kind: 'holiday', label: '' }])}>Add marker</button>
        <button type="button" className={btnPrimary} disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save markers'}</button>
      </div>
    </section>
  );
}

// ─── Step indicator: Check → Post → Recipients → Send ───

type StepState = 'done' | 'now' | 'next';
interface Step { n: number; label: string; state: StepState }

/** Where the month is in the flow (derived only; the panels below work as before). */
function sendSteps(status: PostStatus | undefined, post: SchedulePost | null, recipients: PostRecipient[]): Step[] {
  const posted = !!status?.latest;
  const changed = (status?.changedSinceLatest.length ?? 0) > 0;
  const sentAll = !!post && recipients.length > 0 && recipients.every(r => r.lastSent && r.lastSent.version >= post.version);
  const states: StepState[] = !posted ? ['now', 'next', 'next', 'next']
    : changed ? ['done', 'now', 'next', 'next']
    : sentAll ? ['done', 'done', 'done', 'done']
    : ['done', 'done', 'now', 'next'];
  return ['Check', 'Post', 'Recipients', 'Send and log'].map((label, i) => ({ n: i + 1, label, state: states[i] }));
}

function StepIndicator({ steps }: { steps: Step[] }) {
  return (
    <ol className="ml-auto flex flex-wrap gap-1.5 list-none m-0 p-0" aria-label="Steps">
      {steps.map(s => (
        <li key={s.n} aria-current={s.state === 'now' ? 'step' : undefined}
          className={`flex items-center gap-2 min-h-[40px] px-3 rounded-full text-sm font-semibold ${s.state === 'now' ? 'bg-[#eef2fd] text-[#163aa3]' : 'bg-[#f6f7f9] text-[#3b4450]'}`}>
          <span aria-hidden className={`inline-flex items-center justify-center w-[22px] h-[22px] rounded-full text-xs ${s.state === 'done' ? 'bg-[#1d6b3a] text-white' : s.state === 'now' ? 'bg-[#1f4fd6] text-white' : 'bg-[#d5d9df] text-[#111418]'}`}>
            {s.state === 'done' ? '✓' : s.n}
          </span>
          {s.label}
          <span className="sr-only">{s.state === 'done' ? ' (done)' : s.state === 'now' ? ' (current step)' : ''}</span>
        </li>
      ))}
    </ol>
  );
}

// ─── Page ───

export default function SendPage() {
  const [month, setMonth] = useState(() => format(new Date(), 'yyyy-MM'));
  const [selectedPostId, setSelectedPostId] = useState<number | null>(null);
  const [checkedState, setCheckedState] = useState<{ postId: number; ids: Set<number> } | null>(null);
  const [previewId, setPreviewId] = useState<number | null>(null);

  const status = useQuery({ queryKey: ['post-status', month], queryFn: () => fetchPostStatus(month) });
  const posts = useQuery({ queryKey: ['posts', month], queryFn: () => fetchPosts(month) });
  const markers = useQuery({ queryKey: ['markers', month], queryFn: () => fetchMarkers(month) });

  const post = useMemo(() => {
    const list = posts.data ?? [];
    return list.find(p => p.id === selectedPostId) ?? list[0] ?? null;
  }, [posts.data, selectedPostId]);

  const recipients = useQuery({
    queryKey: ['recipients', post?.id],
    queryFn: () => fetchRecipients(post!.id),
    enabled: !!post,
  });
  const recipientList = recipients.data ?? [];
  const checked = checkedState && checkedState.postId === post?.id ? checkedState.ids : new Set(recipientList.map(r => r.id));

  const steps = sendSteps(status.data, post, recipientList);

  return (
    <div className="max-w-[1400px] mx-auto">
      <div className="flex flex-wrap items-center gap-4 mb-3">
        <Link to={`/?month=${month}`} className="inline-flex items-center min-h-[44px] font-semibold text-[#1f4fd6]">← Schedule</Link>
        <h1 className="text-[32px] leading-tight font-bold text-gray-900">Post and send · {format(new Date(month + '-01T00:00:00'), 'MMMM yyyy')}</h1>
        <StepIndicator steps={steps} />
      </div>
      <div className="flex flex-wrap items-end gap-4 mb-4">
        <p className="text-sm text-gray-600 mr-auto">
          {steps[0].state === 'now'
            ? <>Check the month first: the <Link to={`/rules?month=${month}`} className="font-semibold text-[#1f4fd6] underline">Rules</Link> checklist and the month view’s warnings. Then post.</>
            : steps[1].state === 'now' ? 'The schedule changed since the last post. Post a new version so changed people are re-sent.'
            : steps[2].state === 'now' ? 'Posted. Choose recipients, then create drafts or print pages.'
            : 'Everyone has the latest version.'}
        </p>
        <div>
          <label htmlFor="send-month" className={labelCls}>Month</label>
          <input id="send-month" type="month" className={inputCls} value={month}
            onChange={e => { if (e.target.value) { setMonth(e.target.value); setSelectedPostId(null); setPreviewId(null); } }} />
        </div>
        {(posts.data?.length ?? 0) > 0 && post && (
          <div>
            <label htmlFor="send-version" className={labelCls}>Send from version</label>
            <select id="send-version" className={inputCls} value={post.id} onChange={e => setSelectedPostId(Number(e.target.value))}>
              {posts.data!.map((p, i) => <option key={p.id} value={p.id}>v{p.version} · {format(new Date(p.posted_at), 'MM/dd/yyyy')} · {p.initials}{i === 0 ? ' (latest)' : ''}</option>)}
            </select>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">
        <div className="space-y-4">
          <PostPanel key={`${month}-${status.data?.latest?.id ?? 0}`} month={month} status={status.data} />
          {post ? (
            recipients.isLoading
              ? <p className="text-sm text-gray-600">Loading recipients…</p>
              : <RecipientsPanel
                  key={post.id} post={post} recipients={recipientList} checked={checked}
                  setChecked={ids => setCheckedState({ postId: post.id, ids })}
                  previewId={previewId ?? recipientList[0]?.id ?? null} setPreviewId={setPreviewId}
                />
          ) : (
            <p className={card + ' text-sm text-gray-600'}>Post the month to create e-mails for staff.</p>
          )}
          {markers.data && <MarkersEditor key={`${month}-${markers.dataUpdatedAt}`} month={month} initial={markers.data} />}
        </div>
        {post && recipientList.length > 0 && (
          <PreviewPanel post={post} recipients={recipientList} previewId={previewId ?? recipientList[0].id} setPreviewId={setPreviewId} />
        )}
      </div>
    </div>
  );
}
