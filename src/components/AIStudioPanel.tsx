import React, { useEffect, useState } from 'react';
import {
  Camera,
  Check,
  Clapperboard,
  Film,
  Flame,
  Info,
  Loader2,
  MessageSquare,
  Music,
  Send,
  Scissors,
  Sparkles,
  Undo2,
  Wand2,
} from 'lucide-react';
import { useEditorStore } from '../store/editorStore';
import { resolveApiUrl } from '../platform/platformAdapter';
import type { AIAutomationMode } from '../types/project';

const AUTOMATION_MODES: Array<{
  mode: AIAutomationMode;
  label: string;
  desc: string;
  prompt: string;
  icon: React.FC<{ className?: string }>;
}> = [
  {
    mode: 'auto_reels',
    label: 'Auto Reels',
    desc: '9:16 vertical framing, hook title, warm grade & punchy zoom transitions',
    prompt: 'Convert this project into an engaging 9:16 Instagram Reel with a bold opening hook, warm grade, and punchy transitions.',
    icon: Flame,
  },
  {
    mode: 'gaming_montage',
    label: 'Gaming Montage',
    desc: 'Esports contrast, camera shake / RGB split impacts & glitch cuts',
    prompt: 'Create a high-energy gaming montage with esports colour grade, impact effects, fast pacing, and glitch transitions.',
    icon: Wand2,
  },
  {
    mode: 'cinematic',
    label: 'Cinematic',
    desc: 'Teal & Amber film grade, 35mm grain, dissolves & wide title reveal',
    prompt: 'Give this video a cinematic colour grade, subtle film grain, smooth dissolve transitions, and an elegant wide title reveal.',
    icon: Film,
  },
  {
    mode: 'storytime',
    label: 'Storytime',
    desc: 'Tighter pacing, clean captions & gentle push-in keyframes',
    prompt: 'Edit this as a storytime video: tighten clip pacing, add clean captions, and subtle push-in motion.',
    icon: MessageSquare,
  },
  {
    mode: 'beat_sync',
    label: 'Beat Sync',
    desc: 'Align cuts and flash transitions to detected music beat markers',
    prompt: 'Synchronise the video cuts and flash transitions tightly to the detected music beat markers.',
    icon: Music,
  },
  {
    mode: 'smart_cleanup',
    label: 'Smart Cleanup',
    desc: 'Trim long pauses, tighten cuts & balance exposure cleanly',
    prompt: 'Clean up the timeline by trimming excess duration, removing unnecessary pauses, and balancing exposure and contrast.',
    icon: Scissors,
  },
];

const QUICK_PROMPTS = [
  'Make it faster and more dramatic',
  'Remove the second transition',
  'Make the subtitles bigger',
  'Create an engaging opening title',
];

export const AIStudioPanel: React.FC = () => {
  const aiMessages = useEditorStore((s) => s.aiMessages);
  const isAIBusy = useEditorStore((s) => s.isAIBusy);
  const project = useEditorStore((s) => s.project);
  const sendAIInstruction = useEditorStore((s) => s.sendAIInstruction);
  const applyProposedAIPlan = useEditorStore((s) => s.applyProposedAIPlan);
  const undo = useEditorStore((s) => s.undo);

  const [prompt, setPrompt] = useState('');
  const [selectedMode, setSelectedMode] = useState<AIAutomationMode>('custom');
  const [includeFrame, setIncludeFrame] = useState(true);
  const [aiStatus, setAiStatus] = useState<'checking' | 'available' | 'unconfigured' | 'offline'>('checking');

  useEffect(() => {
    let active = true;
    const checkAvailability = async () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        if (active) setAiStatus('offline');
        return;
      }
      try {
        const resp = await fetch(resolveApiUrl('/api/health'));
        if (!resp.ok) {
          if (active) setAiStatus('offline');
          return;
        }
        const data = (await resp.json()) as { aiAvailable?: boolean };
        if (active) {
          setAiStatus(data.aiAvailable === false ? 'unconfigured' : 'available');
        }
      } catch {
        if (active) setAiStatus('offline');
      }
    };
    void checkAvailability();
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || isAIBusy) return;
    const text = prompt.trim();
    setPrompt('');
    await sendAIInstruction(text, selectedMode, includeFrame);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-[#222834] px-3 py-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold text-white">AI Film Editor</h2>
          <span className="text-[11px] text-[#7C8798] font-mono tabular-nums">
            {project.clips.length} clips
          </span>
        </div>
        <p className="mt-1 text-[11px] leading-relaxed text-[#94A3B8]">
          Describe edits in plain English. Review structured timeline operations before applying.
        </p>
        {(aiStatus === 'unconfigured' || aiStatus === 'offline') && (
          <div className="mt-2 flex items-start gap-1.5 rounded border border-amber-500/35 bg-amber-500/10 px-2 py-1.5 text-[10.5px] leading-snug text-amber-200">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span>
              {aiStatus === 'offline'
                ? 'AI assistant is paused while offline or unreachable. All local editing, effects, colour, audio, and export tools remain fully available.'
                : 'Optional AI backend is not configured on this server (GEMINI_API_KEY unset). All local editing and export tools remain 100% functional.'}
            </span>
          </div>
        )}
      </div>

      {/* Automation Modes */}
      <div className="border-b border-[#222834] p-2.5">
        <div className="mb-1.5 text-[11px] font-medium text-[#94A3B8]">Automation Modes</div>
        <div className="grid grid-cols-2 gap-1.5">
          {AUTOMATION_MODES.map((m) => {
            const Icon = m.icon;
            const active = selectedMode === m.mode;
            return (
              <button
                key={m.mode}
                type="button"
                disabled={isAIBusy}
                onClick={() => {
                  setSelectedMode(m.mode);
                  void sendAIInstruction(m.prompt, m.mode, includeFrame);
                }}
                title={m.desc}
                className={`flex items-center gap-1.5 rounded border px-2 py-1.5 text-left text-[11px] font-medium transition-colors disabled:opacity-50 ${
                  active
                    ? 'border-amber-500/70 bg-amber-500/12 text-amber-300'
                    : 'border-[#252C38] bg-[#141820] text-[#CBD5E1] hover:border-[#374151] hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span className="truncate">{m.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Conversational History & Proposed Plans */}
      <div className="flex-1 space-y-2.5 overflow-y-auto p-2.5">
        {aiMessages.length === 0 ? (
          <div className="space-y-2 pt-1">
            <div className="text-[11px] font-medium text-[#94A3B8]">Try conversational follow-ups</div>
            <div className="flex flex-col gap-1.5">
              {QUICK_PROMPTS.map((qp) => (
                <button
                  key={qp}
                  type="button"
                  onClick={() => {
                    setSelectedMode('custom');
                    void sendAIInstruction(qp, 'custom', includeFrame);
                  }}
                  className="rounded border border-[#222834] bg-[#13171E] px-2.5 py-2 text-left text-[11px] text-[#CBD5E1] transition-colors hover:border-amber-500/50 hover:text-white"
                >
                  {qp}
                </button>
              ))}
            </div>
          </div>
        ) : (
          aiMessages.map((msg) => (
            <div
              key={msg.id}
              className={`rounded-md border p-2.5 text-xs ${
                msg.role === 'user'
                  ? 'border-[#2B3342] bg-[#181D27] text-white'
                  : 'border-[#222834] bg-[#11151C] text-[#CBD5E1]'
              }`}
            >
              <div className="mb-1 flex items-center justify-between text-[10px] text-[#7C8798]">
                <span className="font-medium text-[#94A3B8]">
                  {msg.role === 'user' ? 'You' : 'Gemini Editor'}
                </span>
                <span className="font-mono tabular-nums">
                  {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>
              <p className="leading-relaxed">{msg.content}</p>

              {msg.error && (
                <div className="mt-2 rounded border border-red-500/40 bg-red-500/10 px-2 py-1.5 text-[11px] text-red-300">
                  {msg.error}
                </div>
              )}

              {msg.plan && (
                <div className="mt-2.5 space-y-2 border-t border-[#222834] pt-2">
                  <p className="text-[11px] text-[#94A3B8]">{msg.plan.reasoning}</p>
                  {msg.plan.operations.length > 0 ? (
                    <ul className="space-y-1">
                      {msg.plan.operations.map((op, i) => (
                        <li
                          key={`${msg.id}_op_${i}`}
                          className="flex items-start gap-1.5 text-[11px] text-[#E2E8F0]"
                        >
                          <Clapperboard className="mt-0.5 h-3 w-3 shrink-0 text-amber-400" />
                          <span>{op.description}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-[11px] text-amber-300">No timeline changes were required.</p>
                  )}

                  {msg.plan.warnings && msg.plan.warnings.length > 0 && (
                    <div className="text-[10px] text-amber-400/90">
                      {msg.plan.warnings.join(' ')}
                    </div>
                  )}

                  {msg.plan.operations.length > 0 && (
                    <div className="flex items-center gap-2 pt-1">
                      {!msg.plan.applied ? (
                        <button
                          type="button"
                          onClick={() => applyProposedAIPlan(msg.id)}
                          className="flex flex-1 items-center justify-center gap-1.5 rounded bg-amber-500 px-2.5 py-1.5 text-[11px] font-semibold text-[#0B0D10] hover:bg-amber-400"
                        >
                          <Sparkles className="h-3 w-3" />
                          <span>Apply {msg.plan.operations.length} Edits</span>
                        </button>
                      ) : (
                        <>
                          <span className="flex flex-1 items-center gap-1 text-[11px] font-medium text-emerald-400">
                            <Check className="h-3.5 w-3.5" />
                            Applied to timeline
                          </span>
                          <button
                            type="button"
                            onClick={undo}
                            className="flex items-center gap-1 rounded border border-[#2D3545] px-2 py-1 text-[11px] text-[#CBD5E1] hover:bg-[#1B212C]"
                          >
                            <Undo2 className="h-3 w-3" />
                            <span>Undo</span>
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))
        )}

        {isAIBusy && (
          <div className="flex items-center gap-2 rounded border border-[#222834] bg-[#12161E] px-3 py-2 text-xs text-[#94A3B8]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
            <span>Analyzing timeline and generating edit plan...</span>
          </div>
        )}
      </div>

      {/* Prompt Composer */}
      <form onSubmit={handleSubmit} className="border-t border-[#222834] p-2.5">
        <div className="mb-1.5 flex items-center justify-between">
          <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[#94A3B8]">
            <input
              type="checkbox"
              checked={includeFrame}
              onChange={(e) => setIncludeFrame(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-[#334155] bg-[#141820] accent-amber-500"
            />
            <Camera className="h-3 w-3 text-[#7C8798]" />
            <span>Analyze current frame</span>
          </label>
        </div>
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            aria-label="AI editing instruction"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="e.g. Make it cinematic, add title..."
            className="min-w-0 flex-1 rounded border border-[#252C38] bg-[#141820] px-2.5 py-2 text-xs text-white placeholder-[#64748B] outline-none focus:border-amber-500/70"
          />
          <button
            type="submit"
            disabled={!prompt.trim() || isAIBusy}
            aria-label="Send AI instruction"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-amber-500 text-[#0B0D10] transition-colors hover:bg-amber-400 disabled:opacity-40"
          >
            <Send className="h-3.5 w-3.5" />
          </button>
        </div>
      </form>
    </div>
  );
};
