import React, { useState, useEffect } from 'react';
import { X, Terminal } from 'lucide-react';
import type { CreateSessionInput, SystemInfo } from '../types';

interface NewSessionModalProps {
  open: boolean;
  system: SystemInfo | null;
  onClose: () => void;
  onCreate: (input: CreateSessionInput) => Promise<void>;
}

export const NewSessionModal: React.FC<NewSessionModalProps> = ({
  open,
  system,
  onClose,
  onCreate,
}) => {
  const [name, setName] = useState('');
  const [cwd, setCwd] = useState('');
  const [shell, setShell] = useState('');
  const [tmuxSession, setTmuxSession] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName('');
      setCwd(system?.cwd || '');
      setShell(system?.shell || '/bin/bash');
      setTmuxSession('');
      setError(null);
    }
  }, [open, system]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await onCreate({
        name: name.trim() || undefined,
        cwd: cwd.trim() || undefined,
        shell: shell.trim() || undefined,
        tmuxSession: tmuxSession.trim() || undefined,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to launch console');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#031b4e]/50 p-4"
      onMouseDown={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl bg-white border border-[#e5e8ed] shadow-2xl overflow-hidden"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#e5e8ed] flex items-center justify-between bg-[#f5f7fb]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#0069ff] text-white flex items-center justify-center">
              <Terminal className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-[#031b4e]">New Console Session</h2>
              <p className="text-[12px] text-[#5b6987]">
                Launch a custom shell or attach to tmux
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-[#5b6987] hover:text-[#031b4e] hover:bg-[#e5e8ed]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {error && (
            <div className="px-3 py-2 rounded-md bg-red-50 border border-red-200 text-red-700 text-[12px]">
              {error}
            </div>
          )}

          <div>
            <label className="block text-[12px] font-semibold text-[#031b4e] mb-1">
              Session Name <span className="font-normal text-[#5b6987]">(optional)</span>
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Deploy Watch, Build Logs"
              className="w-full px-3 py-2 rounded-md border border-[#e5e8ed] text-[13px] text-[#031b4e] focus:outline-none focus:border-[#0069ff]"
              autoFocus
            />
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-[#031b4e] mb-1">
              Working Directory (CWD)
            </label>
            <input
              type="text"
              value={cwd}
              onChange={(e) => setCwd(e.target.value)}
              placeholder="/home/user"
              className="w-full px-3 py-2 rounded-md border border-[#e5e8ed] font-mono text-[12px] text-[#031b4e] focus:outline-none focus:border-[#0069ff]"
            />
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-[#031b4e] mb-1">
              Shell Binary
            </label>
            <input
              type="text"
              value={shell}
              onChange={(e) => setShell(e.target.value)}
              placeholder="/bin/bash"
              className="w-full px-3 py-2 rounded-md border border-[#e5e8ed] font-mono text-[12px] text-[#031b4e] focus:outline-none focus:border-[#0069ff]"
            />
            <div className="mt-1.5 flex items-center gap-1.5">
              {['/bin/bash', '/bin/zsh', '/bin/sh'].map((sh) => (
                <button
                  key={sh}
                  type="button"
                  onClick={() => setShell(sh)}
                  className="px-2 py-0.5 rounded bg-[#f5f7fb] hover:bg-[#e5e8ed] border border-[#e5e8ed] font-mono text-[11px] text-[#5b6987] hover:text-[#031b4e]"
                >
                  {sh}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-[#031b4e] mb-1">
              tmux Session <span className="font-normal text-[#5b6987]">(optional, attach or create)</span>
            </label>
            <input
              type="text"
              value={tmuxSession}
              onChange={(e) => setTmuxSession(e.target.value)}
              placeholder="e.g. main (letters, digits, . _ -)"
              className="w-full px-3 py-2 rounded-md border border-[#e5e8ed] font-mono text-[12px] text-[#031b4e] focus:outline-none focus:border-[#0069ff]"
            />
          </div>

          <div className="pt-2 flex items-center justify-end gap-2 border-t border-[#e5e8ed]">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-md border border-[#e5e8ed] text-[13px] font-medium text-[#5b6987] hover:text-[#031b4e] hover:bg-[#f5f7fb]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 rounded-md bg-[#0069ff] hover:bg-[#0059d6] disabled:opacity-50 text-white text-[13px] font-semibold shadow-sm transition-colors"
            >
              {submitting ? 'Launching...' : 'Launch Console'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
