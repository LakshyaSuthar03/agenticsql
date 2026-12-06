import { useState } from 'react';
import { CheckIcon, CopyIcon } from './Icons';

const KEYWORDS = new Set(
  (
    'select from where group by order having limit offset join left right inner outer full cross on as and or not ' +
    'in is null case when then else end with distinct union all desc asc between like ilike exists over partition ' +
    'interval filter coalesce count sum avg min max round date_trunc to_char extract cast nullif true false'
  ).split(' '),
);

const TOKEN = /('(?:[^']|'')*')|(--[^\n]*)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_]*)|(\s+)|(.)/g;

/** Lightweight highlighter: builds spans, never injects HTML. */
function highlight(sql: string) {
  const parts: React.ReactNode[] = [];
  let i = 0;
  for (const m of sql.matchAll(TOKEN)) {
    const [text, str, comment, num, word] = m;
    let cls = '';
    if (str) cls = 'text-emerald-300';
    else if (comment) cls = 'text-slate-500 italic';
    else if (num) cls = 'text-amber-300';
    else if (word && KEYWORDS.has(word.toLowerCase())) cls = 'text-sky-300 font-medium';
    parts.push(cls ? <span key={i++} className={cls}>{text}</span> : text);
  }
  return parts;
}

export function SqlViewer({ sql }: { sql: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(sql).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="relative overflow-hidden rounded-lg bg-slate-900">
      <button
        type="button"
        onClick={copy}
        className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-md bg-slate-800 px-2 py-1 text-xs text-slate-300 hover:bg-slate-700 hover:text-white"
      >
        {copied ? <CheckIcon width={14} height={14} /> : <CopyIcon width={14} height={14} />}
        {copied ? 'Copied' : 'Copy'}
      </button>
      <pre className="max-h-80 overflow-auto p-4 pr-20 font-mono text-[13px] leading-relaxed text-slate-100">
        <code>{highlight(sql)}</code>
      </pre>
    </div>
  );
}
