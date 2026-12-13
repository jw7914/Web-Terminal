import React, { useState, useEffect, useRef } from 'react';
import { ClipboardPaste, X } from 'lucide-react';

interface PasteModalProps {
  open: boolean;
  onClose: () => void;
  onPaste: (text: string) => void;
}

export const PasteModal: React.FC<PasteModalProps> = ({ open, onClose, onPaste }) => {
  const [text, setText] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) {
      setText('');
      setTimeout(() => textareaRef.current?.focus(), 20);
    }
  }, [open]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (text) {
      onPaste(text);
    }
    onClose();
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
        <div className="px-5 py-3.5 border-b border-[#e5e8ed] flex items-center justify-between bg-[#f5f7fb]">
          <div className="flex items-center gap-2">
            <ClipboardPaste className="w-4 h-4 text-[#0069ff]" />
            <h2 className="text-[14px] font-semibold text-[#031b4e]">Paste into Terminal</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-[#5b6987] hover:text-[#031b4e]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-3">
          <p className="text-[12px] text-[#5b6987]">
            Browser clipboard access is restricted in this context. Paste your text below and press Send.
          </p>
          <textarea
            ref={textareaRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={5}
            placeholder="Ctrl+V / Cmd+V here..."
            className="w-full px-3 py-2 rounded-md border border-[#e5e8ed] font-mono text-[12px] text-[#031b4e] focus:outline-none focus:border-[#0069ff]"
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-md border border-[#e5e8ed] text-[12px] font-medium text-[#5b6987]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-3.5 py-1.5 rounded-md bg-[#0069ff] hover:bg-[#0059d6] text-white text-[12px] font-semibold"
            >
              Send to Terminal
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
