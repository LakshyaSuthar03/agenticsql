import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { SendIcon } from './Icons';
import { Spinner } from './Spinner';

const MAX = 500;

export function QuestionInput({ onSubmit, busy }: { onSubmit: (q: string) => void; busy: boolean }) {
  const [value, setValue] = useState('');
  const trimmed = value.trim();
  const valid = trimmed.length >= 3 && trimmed.length <= MAX;

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (!valid || busy) return;
    onSubmit(trimmed);
    setValue('');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <form onSubmit={submit} className="rounded-xl border border-slate-300 bg-white shadow-sm focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-100">
      <label htmlFor="question" className="sr-only">Ask a question about your data</label>
      <textarea
        id="question"
        rows={2}
        maxLength={MAX}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Ask a question, e.g. “Top 5 products by revenue in 2026”"
        className="block w-full resize-none rounded-t-xl bg-transparent px-4 pt-3 text-[15px] outline-none placeholder:text-slate-400"
      />
      <div className="flex items-center justify-between px-3 pb-2">
        <span className="text-xs text-slate-400">Enter to send · Shift+Enter for a new line · {value.length}/{MAX}</span>
        <button
          type="submit"
          disabled={!valid || busy}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300"
        >
          {busy ? <Spinner /> : <SendIcon width={16} height={16} />}
          {busy ? 'Running' : 'Ask'}
        </button>
      </div>
    </form>
  );
}
