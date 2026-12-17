"use client";

import type { RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { VoiceControls } from "@/components/dashboard/voice-controls";
import { useLayout } from "@/components/dashboard/layout-shell";
import { useVoice } from "@/components/dashboard/voice-provider";
import { useIsMobile } from "@/lib/hooks/use-is-mobile";
import type { PipelinePhase } from "@/lib/pipeline-phase";

interface PromptInputBarProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  placeholder: string;
  disabled: boolean;
  inputDisabled?: boolean;
  phase: PipelinePhase;
  inputRef?: RefObject<HTMLInputElement | null>;
  onVoiceActivate?: () => void;
  onVoiceDeactivate?: () => void;
}

export function PromptInputBar({
  value,
  onChange,
  onSubmit,
  placeholder,
  disabled,
  inputDisabled,
  phase,
  inputRef,
  onVoiceActivate,
  onVoiceDeactivate,
}: PromptInputBarProps) {
  const { isDemo } = useLayout();
  const voice = useVoice();
  const isMobile = useIsMobile();

  const activate = onVoiceActivate ?? voice.handleVoiceActivate;
  const deactivate = onVoiceDeactivate ?? voice.handleVoiceDeactivate;
  const showMobileVoiceDock = isMobile && (voice.voiceActive || voice.voiceConnecting);

  const voiceProps = {
    isActive: voice.voiceActive,
    emotionalState: voice.emotionalState,
    stressLevel: voice.stressLevel,
    inputLevel: voice.inputLevel,
    connectionState: voice.connectionState,
    isSpeaking: voice.isSpeaking,
    sidecarStatus: voice.sidecarStatus,
    disabled,
    volume: voice.volume,
    onVolumeChange: voice.setVolume,
    onActivate: activate,
    onDeactivate: deactivate,
    phase,
    isDemo,
  };

  if (showMobileVoiceDock) {
    return <VoiceControls {...voiceProps} mobile />;
  }

  return (
    <div className="glass-elevated input-glow border-t px-4 pt-4 pb-safe sm:px-6 lg:px-8">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
        className="mx-auto flex max-w-4xl gap-2 sm:gap-3"
      >
        <Input
          ref={inputRef}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          disabled={inputDisabled ?? disabled}
          className="flex-1"
        />
        <VoiceControls {...voiceProps} />
        <Button
          type="submit"
          disabled={!value.trim() || disabled}
          className="min-h-[44px] min-w-[44px] sm:min-h-9 sm:min-w-9"
        >
          <span className="hidden sm:inline">Send</span>
          <span className="sm:hidden">Go</span>
        </Button>
      </form>
    </div>
  );
}
