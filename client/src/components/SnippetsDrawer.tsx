import React, { useState, useMemo } from 'react';
import {
  X,
  Plus,
  Play,
  ClipboardCopy,
  Trash2,
  Search,
  Code2,
  Zap,
} from 'lucide-react';
import type { CreateSnippetInput, Snippet } from '../types';

interface SnippetsDrawerProps {
  open: boolean;
  snippets: Snippet[];
  onClose: () => void;
  onRunSnippet: (snippet: Snippet, forceRun: boolean) => void;
  onCreateSnippet: (input: CreateSnippetInput) => Promise<void>;
  onDeleteSnippet: (id: string) => Promise<void>;
}

export const SnippetsDrawer: React.FC<SnippetsDrawerProps> = ({
  open,
  snippets,
  onClose,
  onRunSnippet,
  onCreateSnippet,
  onDeleteSnippet,
}) => {
  const [query, setQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [showAddForm, setShowAddForm] = useState(false);

  // Add form state
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [category, setCategory] = useState('System');
  const [description, setDescription] = useState('');
  const [autoRun, setAutoRun] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const categories = useMemo(() => {
    const set = new Set<string>();
    snippets.forEach((s) => {
      if (s.category) set.add(s.category);
    });
    return ['All', ...Array.from(set).sort()];
  }, [snippets]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return snippets.filter((s) => {
      if (selectedCategory !== 'All' && s.category !== selectedCategory) {
        return false;
      }
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.command.toLowerCase().includes(q) ||
        (s.description ?? '').toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q)
      );
    });
  }, [snippets, query, selectedCategory]);

  const grouped = useMemo(() => {
    const map = new Map<string, Snippet[]>();
    for (const s of filtered) {
      const cat = s.category || 'General';
      const arr = map.get(cat) ?? [];
      arr.push(s);
      map.set(cat, arr);
    }
    return Array.from(map.entries());
  }, [filtered]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !command.trim()) {
      setFormError('Name and command are required.');
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      await onCreateSnippet({
        name: name.trim(),
        command: command.trim(),
        category: category.trim() || 'General',
        description: description.trim() || undefined,
        autoRun,
      });
      setName('');
      setCommand('');
      setDescription('');
      setAutoRun(true);
      setShowAddForm(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save snippet');
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <aside
      data-testid="snippets-drawer"
      className="w-[330px] shrink-0 bg-white border-l border-[#e5e8ed] flex flex-col min-h-0 shadow-sm z-20"
    >
      {/* Header */}
      <div className="px-4 py-3 border-b border-[#e5e8ed] flex items-center justify-between gap-2 bg-[#f5f7fb]">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-md bg-[#0069ff]/10 text-[#0069ff] flex items-center justify-center">
            <Code2 className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-[13px] font-semibold text-[#031b4e] leading-tight">
              Quick Snippets
            </h2>
            <p className="text-[11px] text-[#5b6987]">
              One-click run or paste into terminal
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            data-testid="add-snippet-toggle"
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
              showAddForm
                ? 'bg-[#031b4e] text-white'
                : 'bg-[#0069ff] hover:bg-[#0059d6] text-white'
            }`}
          >
            <Plus className="w-3.5 h-3.5" />
            Add
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-[#5b6987] hover:text-[#031b4e] hover:bg-[#e5e8ed]/60"
            aria-label="Close snippets drawer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Add Snippet Form */}
      {showAddForm && (
        <form
          onSubmit={handleSubmit}
          className="p-3.5 border-b border-[#e5e8ed] bg-[#f5f7fb]/60 space-y-2.5"
        >
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold text-[#031b4e]">New Snippet</span>
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="text-[11px] text-[#5b6987] hover:text-[#031b4e]"
            >
              Cancel
            </button>
          </div>

          {formError && (
            <div className="px-2.5 py-1.5 rounded bg-red-50 border border-red-200 text-red-700 text-[11px]">
              {formError}
            </div>
          )}

          <div>
            <input
              type="text"
              placeholder="Snippet name (e.g. Disk Usage)"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-md border border-[#e5e8ed] bg-white text-[12px] text-[#031b4e] focus:outline-none focus:border-[#0069ff]"
              required
            />
          </div>

          <div>
            <textarea
              placeholder="Command (e.g. df -h)"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              rows={2}
              className="w-full px-2.5 py-1.5 rounded-md border border-[#e5e8ed] bg-white text-[12px] font-mono text-[#031b4e] focus:outline-none focus:border-[#0069ff]"
              required
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              placeholder="Category"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="px-2.5 py-1.5 rounded-md border border-[#e5e8ed] bg-white text-[12px] text-[#031b4e] focus:outline-none focus:border-[#0069ff]"
            />
            <input
              type="text"
              placeholder="Description (optional)"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="px-2.5 py-1.5 rounded-md border border-[#e5e8ed] bg-white text-[12px] text-[#031b4e] focus:outline-none focus:border-[#0069ff]"
            />
          </div>

          <label className="flex items-center gap-2 text-[12px] text-[#5b6987] cursor-pointer">
            <input
              type="checkbox"
              checked={autoRun}
              onChange={(e) => setAutoRun(e.target.checked)}
              className="rounded border-[#cbd5e1] text-[#0069ff] focus:ring-[#0069ff]"
            />
            Auto-execute (press Enter immediately)
          </label>

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-1.5 rounded-md bg-[#0069ff] hover:bg-[#0059d6] disabled:opacity-50 text-white text-[12px] font-semibold transition-colors"
          >
            {submitting ? 'Saving...' : 'Save Snippet'}
          </button>
        </form>
      )}

      {/* Search & Category Filter */}
      <div className="p-3 border-b border-[#e5e8ed] space-y-2">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[#5b6987] absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter snippets..."
            className="w-full pl-8 pr-3 py-1.5 rounded-md border border-[#e5e8ed] bg-[#f5f7fb] focus:bg-white text-[12px] text-[#031b4e] placeholder:text-[#5b6987]/70 focus:outline-none focus:border-[#0069ff]"
          />
        </div>

        <div className="flex items-center gap-1 flex-wrap">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`px-2 py-0.5 rounded-full text-[11px] font-medium transition-colors ${
                selectedCategory === cat
                  ? 'bg-[#031b4e] text-white'
                  : 'bg-[#f5f7fb] text-[#5b6987] hover:bg-[#e5e8ed] hover:text-[#031b4e]'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {/* Snippets List */}
      <div className="flex-1 overflow-y-auto panel-scroll p-3 space-y-4">
        {grouped.length === 0 ? (
          <div className="py-10 text-center text-[12px] text-[#5b6987]">
            No matching snippets found.
          </div>
        ) : (
          grouped.map(([cat, items]) => (
            <div key={cat}>
              <h3 className="text-[10px] font-bold uppercase tracking-wider text-[#5b6987] px-1 mb-2">
                {cat}
              </h3>
              <div className="space-y-2">
                {items.map((snippet) => (
                  <div
                    key={snippet.id}
                    data-testid={`snippet-card-${snippet.id}`}
                    className="group rounded-lg border border-[#e5e8ed] hover:border-[#0069ff]/40 bg-white hover:shadow-sm p-2.5 transition-all"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[12px] font-semibold text-[#031b4e] truncate">
                            {snippet.name}
                          </span>
                          {snippet.autoRun && (
                            <span
                              title="Auto-runs on click"
                              className="inline-flex items-center text-[9px] font-semibold px-1.5 py-0.2 rounded bg-[#15cd72]/15 text-[#0b7a42]"
                            >
                              <Zap className="w-2.5 h-2.5 mr-0.5" />
                              auto
                            </span>
                          )}
                        </div>
                        {snippet.description && (
                          <p className="text-[11px] text-[#5b6987] mt-0.5 line-clamp-2">
                            {snippet.description}
                          </p>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => onDeleteSnippet(snippet.id)}
                        title="Delete snippet"
                        className="p-1 rounded text-[#5b6987] hover:text-red-600 hover:bg-red-50 opacity-0 group-hover:opacity-100 transition-opacity shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <pre
                      role="button"
                      tabIndex={0}
                      onClick={() => onRunSnippet(snippet, snippet.autoRun)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onRunSnippet(snippet, snippet.autoRun);
                        }
                      }}
                      title={
                        snippet.autoRun
                          ? 'Click to run immediately'
                          : 'Click to paste into terminal'
                      }
                      className="mt-2 px-2 py-1.5 rounded bg-[#0b1220] hover:bg-[#101c33] text-[#d6e1f0] text-[11px] font-mono overflow-x-auto whitespace-pre-wrap break-all cursor-pointer transition-colors"
                    >
                      {snippet.command}
                    </pre>

                    <div className="mt-2 flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onRunSnippet(snippet, true)}
                        className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded-md bg-[#0069ff] hover:bg-[#0059d6] text-white text-[11px] font-semibold transition-colors"
                      >
                        <Play className="w-3 h-3" />
                        Run
                      </button>
                      <button
                        type="button"
                        onClick={() => onRunSnippet(snippet, false)}
                        title="Paste command without pressing Enter"
                        className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded-md bg-[#f5f7fb] hover:bg-[#e5e8ed] text-[#031b4e] border border-[#e5e8ed] text-[11px] font-medium transition-colors"
                      >
                        <ClipboardCopy className="w-3 h-3 text-[#5b6987]" />
                        Paste
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))
        )}
      </div>
    </aside>
  );
};
