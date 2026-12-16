import React, { useState } from 'react';
import { Share2, Copy, Check, MessageCircle } from 'lucide-react';

export const OFFICIAL_SITE_URL = 'https://sunmoonhotels.com/';
export const OFFICIAL_SHARE_TITLE = 'Sun Moon Suites | Premium Stay in Noida';
export const OFFICIAL_WHATSAPP_SHARE_TEXT =
  'Sun Moon Suites | Premium Stay in Noida\n' +
  'GT-20, Sector 117, Noida, Uttar Pradesh – 201316 (Near Medanta Hospital)\n' +
  'Phone / WhatsApp: +91 85868 68442\n' +
  'https://sunmoonhotels.com/';

interface ShareWebsiteActionsProps {
  variant?: 'card' | 'footer';
}

export const ShareWebsiteActions: React.FC<ShareWebsiteActionsProps> = ({
  variant = 'card',
}) => {
  const [feedback, setFeedback] = useState<'idle' | 'copied' | 'shared' | 'error'>('idle');

  const whatsappShareUrl = `https://wa.me/?text=${encodeURIComponent(
    OFFICIAL_WHATSAPP_SHARE_TEXT
  )}`;

  const showTemporaryFeedback = (next: 'copied' | 'shared' | 'error') => {
    setFeedback(next);
    window.setTimeout(() => setFeedback('idle'), 2600);
  };

  const handleCopyLink = async () => {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(OFFICIAL_SITE_URL);
        showTemporaryFeedback('copied');
        return;
      }
      const textarea = document.createElement('textarea');
      textarea.value = OFFICIAL_SITE_URL;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(textarea);
      showTemporaryFeedback(ok ? 'copied' : 'error');
    } catch {
      showTemporaryFeedback('error');
    }
  };

  const handleNativeShare = async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: OFFICIAL_SHARE_TITLE,
          text: OFFICIAL_WHATSAPP_SHARE_TEXT,
          url: OFFICIAL_SITE_URL,
        });
        showTemporaryFeedback('shared');
        return;
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
      }
    }
    await handleCopyLink();
  };

  if (variant === 'footer') {
    return (
      <div className="pt-2 border-t border-stone-800/80 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleNativeShare}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-stone-900 hover:bg-stone-800 border border-stone-700 text-[11px] font-medium text-stone-200 transition-colors cursor-pointer"
          >
            <Share2 className="w-3 h-3 text-amber-400" aria-hidden="true" />
            <span>Share Website</span>
          </button>

          <a
            href={whatsappShareUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-emerald-950/70 hover:bg-emerald-900/80 border border-emerald-800/70 text-[11px] font-medium text-emerald-300 transition-colors"
          >
            <MessageCircle className="w-3 h-3 text-emerald-400" aria-hidden="true" />
            <span>WhatsApp</span>
          </a>

          <button
            type="button"
            onClick={handleCopyLink}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-stone-900 hover:bg-stone-800 border border-stone-700 text-[11px] font-medium text-stone-300 transition-colors cursor-pointer"
            aria-label="Copy official website link"
          >
            {feedback === 'copied' ? (
              <Check className="w-3 h-3 text-emerald-400" aria-hidden="true" />
            ) : (
              <Copy className="w-3 h-3 text-stone-400" aria-hidden="true" />
            )}
            <span>{feedback === 'copied' ? 'Copied' : 'Copy Link'}</span>
          </button>
        </div>

        {feedback !== 'idle' && (
          <p className="text-[11px] text-emerald-400" role="status" aria-live="polite">
            {feedback === 'copied' && 'Website link copied to clipboard.'}
            {feedback === 'shared' && 'Shared successfully.'}
            {feedback === 'error' && 'Please copy https://sunmoonhotels.com/ manually.'}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="pt-2 border-t border-stone-200/80 space-y-2">
      <div className="grid grid-cols-3 gap-2">
        <button
          type="button"
          onClick={handleNativeShare}
          className="py-2 px-2.5 bg-white hover:bg-stone-100 text-stone-800 border border-stone-300 text-[11px] font-semibold rounded-lg transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Share2 className="w-3.5 h-3.5 text-amber-800" aria-hidden="true" />
          <span>Share</span>
        </button>

        <a
          href={whatsappShareUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="py-2 px-2.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-200 text-[11px] font-semibold rounded-lg transition-colors flex items-center justify-center gap-1.5"
        >
          <MessageCircle className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
          <span>WhatsApp</span>
        </a>

        <button
          type="button"
          onClick={handleCopyLink}
          className="py-2 px-2.5 bg-white hover:bg-stone-100 text-stone-800 border border-stone-300 text-[11px] font-semibold rounded-lg transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
        >
          {feedback === 'copied' ? (
            <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
          ) : (
            <Copy className="w-3.5 h-3.5 text-stone-600" aria-hidden="true" />
          )}
          <span>{feedback === 'copied' ? 'Copied!' : 'Copy Link'}</span>
        </button>
      </div>

      {feedback !== 'idle' && (
        <p
          className={`text-[11px] text-center font-medium ${
            feedback === 'error' ? 'text-amber-800' : 'text-emerald-700'
          }`}
          role="status"
          aria-live="polite"
        >
          {feedback === 'copied' && 'Official link copied: https://sunmoonhotels.com/'}
          {feedback === 'shared' && 'Website link shared successfully.'}
          {feedback === 'error' && 'Copy unavailable — share https://sunmoonhotels.com/ directly.'}
        </p>
      )}
    </div>
  );
};
