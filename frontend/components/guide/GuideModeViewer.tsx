import React, { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import {
  View,
  Image,
  Text,
  StyleSheet,
  LayoutChangeEvent,
  Pressable,
  Platform,
} from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withRepeat,
  withSequence,
  withTiming,
  cancelAnimation,
} from 'react-native-reanimated';
import { ArrowLeft, ArrowRight, Mic, Square } from 'lucide-react-native';
import * as Speech from 'expo-speech';
import { useAudioRecorder, useAudioRecorderState, RecordingPresets, setAudioModeAsync, requestRecordingPermissionsAsync } from 'expo-audio';
import Svg, { Polygon as SvgPolygon, Circle as SvgCircle, Line as SvgLine } from 'react-native-svg';
import { ComponentLabel } from './ComponentLabel';
import type { GuideModeResult } from '../../src/types';
import { BACKEND_URL } from '../../src/config';
import { router } from 'expo-router';

interface Props {
  result: GuideModeResult;
}

interface VoiceStep {
  stepNumber: number;
  title: string;
  description: string;
  target_component?: string | null;
}

interface VoiceAnswer {
  type: 'steps' | 'message';
  query: string;
  text?: string;
  steps?: VoiceStep[];
}

type VoicePhase = 'IDLE' | 'LISTENING' | 'THINKING' | 'ANSWERING';

// ── Soundwave bars ─────────────────────────────────────────────────────────────
function SoundwaveBar({ height, delay }: { height: number; delay: number }) {
  const scaleY = useSharedValue(0.3);
  useEffect(() => {
    scaleY.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 400 + delay }),
        withTiming(0.3, { duration: 400 + delay })
      ),
      -1,
      true
    );
    return () => {
      cancelAnimation(scaleY);
      scaleY.value = 0.3;
    };
  }, []);
  const style = useAnimatedStyle(() => ({ transform: [{ scaleY: scaleY.value }] }));
  return (
    <Animated.View
      style={[{ width: 4, height, backgroundColor: '#fff', borderRadius: 2 }, style]}
    />
  );
}

// ── Pulse ring ─────────────────────────────────────────────────────────────────
function PulseRing({ color }: { color: string }) {
  const pulse = useSharedValue(1);
  useEffect(() => {
    pulse.value = withRepeat(
      withSequence(
        withTiming(1.12, { duration: 1200 }),
        withTiming(1, { duration: 1200 })
      ),
      -1,
      true
    );
    return () => {
      cancelAnimation(pulse);
      pulse.value = 1;
    };
  }, []);
  const style = useAnimatedStyle(() => ({ transform: [{ scale: pulse.value }] }));
  return (
    <Animated.View
      style={[
        { position: 'absolute', width: 110, height: 110, borderRadius: 55, borderWidth: 1.5, borderColor: color, opacity: 0.4 },
        style,
      ]}
    />
  );
}

// ── computeContainRect ─────────────────────────────────────────────────────────
function computeContainRect(containerW: number, containerH: number, imageW: number, imageH: number) {
  if (!containerW || !containerH || !imageW || !imageH) {
    return { imgLeft: 0, imgTop: 0, imgWidth: containerW, imgHeight: containerH };
  }
  const scale = Math.min(containerW / imageW, containerH / imageH);
  const imgWidth = imageW * scale;
  const imgHeight = imageH * scale;
  return {
    imgLeft: (containerW - imgWidth) / 2,
    imgTop: (containerH - imgHeight) / 2,
    imgWidth,
    imgHeight,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
export function GuideModeViewer({ result }: Props) {

  // ── Component selection ──────────────────────────────────────────────────
  const [selectedPartIndex, setSelectedPartIndex] = useState(0);

  // ── Image layout ─────────────────────────────────────────────────────────
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const onContainerLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setContainerSize({ width, height });
  }, []);

  const nativeWidth = result.image_width || 768;
  const nativeHeight = result.image_height || 768;
  const imageRect = useMemo(
    () => computeContainRect(containerSize.width, containerSize.height, nativeWidth, nativeHeight),
    [containerSize, nativeWidth, nativeHeight]
  );

  // ── Label collision resolution ───────────────────────────────────────────
  const resolvedLabels = useMemo(() => {
    if (containerSize.width <= 0 || imageRect.imgWidth <= 0) return [];
    const scaleX = imageRect.imgWidth / nativeWidth;
    const scaleY = imageRect.imgHeight / nativeHeight;
    const W = 138; const H = 32;
    const initialRects = result.parts.map(part => {
      const [bx1, by1, bx2] = part.bbox;
      const centerX = imageRect.imgLeft + ((bx1 + bx2) / 2) * scaleX;
      const bboxTop = imageRect.imgTop + by1 * scaleY;
      return { left: centerX - W / 2, top: bboxTop - H - 8 };
    });
    const resolved = initialRects.map(r => ({ ...r }));
    const sortedIdx = resolved.map((_, i) => i).sort((a, b) => resolved[a].top - resolved[b].top);
    for (let iter = 0; iter < 10; iter++) {
      let changed = false;
      for (let i = 0; i < sortedIdx.length; i++) {
        for (let j = i + 1; j < sortedIdx.length; j++) {
          const a = resolved[sortedIdx[i]], b = resolved[sortedIdx[j]];
          const xOv = Math.max(0, W + 10 - Math.abs((a.left + W / 2) - (b.left + W / 2)));
          const yOv = Math.max(0, H + 8 - Math.abs(a.top - b.top));
          if (xOv > 0 && yOv > 0) { b.top += yOv; changed = true; }
        }
      }
      if (!changed) break;
    }
    return resolved.map(r => ({
      left: Math.min(Math.max(r.left, 6), containerSize.width - W - 6),
      top: Math.min(Math.max(r.top, 6), containerSize.height - H - 6),
    }));
  }, [containerSize, imageRect, result.parts, nativeWidth, nativeHeight]);

  // ── Scale polygon coordinates to layout space and compute centroids ──────
  const partPolygon = useMemo(() => {
    if (containerSize.width <= 0 || imageRect.imgWidth <= 0) return [];
    const scaleX = imageRect.imgWidth / nativeWidth;
    const scaleY = imageRect.imgHeight / nativeHeight;

    return result.parts.map(part => {
      let rawPoints = part.polygon;
      // Fallback if polygon is missing/empty: build standard bounding box rectangle points
      if (!rawPoints || rawPoints.length === 0) {
        const [x1, y1, x2, y2] = part.bbox;
        rawPoints = [
          [x1, y1],
          [x2, y1],
          [x2, y2],
          [x1, y2],
        ];
      }

      // Map each coordinate to layout container space
      const mapped = rawPoints.map(([px, py]) => {
        const x = imageRect.imgLeft + px * scaleX;
        const y = imageRect.imgTop + py * scaleY;
        return [x, y] as [number, number];
      });

      // Calculate centroid of the polygon for placing the anchor dot
      let sumX = 0, sumY = 0;
      mapped.forEach(([x, y]) => {
        sumX += x;
        sumY += y;
      });
      const centroidX = sumX / mapped.length;
      const centroidY = sumY / mapped.length;

      // Convert array of points to SVG string format "x1,y1 x2,y2 ..."
      const pointsStr = mapped.map(([x, y]) => `${x},${y}`).join(' ');

      return {
        pointsStr,
        centroidX,
        centroidY,
      };
    });
  }, [containerSize, imageRect, result.parts, nativeWidth, nativeHeight]);


  // ── Voice assistant state ────────────────────────────────────────────────
  const [voicePhase, setVoicePhase] = useState<VoicePhase>('IDLE');
  const [voiceAnswer, setVoiceAnswer] = useState<VoiceAnswer | null>(null);
  const [voiceStepIndex, setVoiceStepIndex] = useState(0);
  const [recentTurns, setRecentTurns] = useState<{ role: 'user' | 'assistant'; content: string }[]>([]);

  // ── Highlight component associated with the current voice step ─────────────
  useEffect(() => {
    if (voiceAnswer?.type === 'steps' && voiceAnswer.steps && voiceAnswer.steps[voiceStepIndex]) {
      const step = voiceAnswer.steps[voiceStepIndex];
      const targetCompName = step.target_component;
      let matched = false;

      // 1. Exact or substring match from LLM target_component field
      if (targetCompName) {
        const matchIdx = result.parts.findIndex(p => 
          p.name.toLowerCase().replace(/[^a-z0-9]/g, '') === targetCompName.toLowerCase().replace(/[^a-z0-9]/g, '') ||
          p.name.toLowerCase().includes(targetCompName.toLowerCase()) ||
          targetCompName.toLowerCase().includes(p.name.toLowerCase())
        );
        if (matchIdx !== -1) {
          setSelectedPartIndex(matchIdx);
          matched = true;
        }
      }

      // 2. Fallback: local keyword matching on title + description
      if (!matched) {
        const textToSearch = `${step.title} ${step.description}`.toLowerCase();
        let bestMatchIdx = -1;
        let bestMatchLen = 0;

        result.parts.forEach((p, idx) => {
          const partName = p.name.toLowerCase();
          // Check for exact substring match
          if (textToSearch.includes(partName) && partName.length > bestMatchLen) {
            bestMatchIdx = idx;
            bestMatchLen = partName.length;
          }
          // Common aliases
          else if (partName.includes('cord') || partName.includes('power')) {
            if ((textToSearch.includes('cord') || textToSearch.includes('plug') || textToSearch.includes('power') || textToSearch.includes('unplug')) && 5 > bestMatchLen) {
              bestMatchIdx = idx;
              bestMatchLen = 5;
            }
          }
          else if (partName.includes('keyboard')) {
            if ((textToSearch.includes('keys') || textToSearch.includes('keyboard')) && 5 > bestMatchLen) {
              bestMatchIdx = idx;
              bestMatchLen = 5;
            }
          }
          else if (partName.includes('trackpad') || partName.includes('touchpad')) {
            if ((textToSearch.includes('touchpad') || textToSearch.includes('trackpad') || textToSearch.includes('mouse')) && 5 > bestMatchLen) {
              bestMatchIdx = idx;
              bestMatchLen = 5;
            }
          }
        });

        if (bestMatchIdx !== -1) {
          setSelectedPartIndex(bestMatchIdx);
        }
      }
    }
  }, [voiceAnswer, voiceStepIndex, result.parts]);

  const sessionActiveRef = useRef(false);
  const isProcessingRef = useRef(false);

  const audioRecorder = useAudioRecorder({ ...RecordingPresets.HIGH_QUALITY, isMeteringEnabled: true });
  const recorderState = useAudioRecorderState(audioRecorder, 100);

  // Request permissions once
  const permissionsGranted = useRef(false);
  const ensurePermissions = useCallback(async () => {
    if (permissionsGranted.current) return true;
    try {
      const { granted } = await requestRecordingPermissionsAsync();
      if (!granted) return false;
      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
        interruptionMode: 'doNotMix',
        shouldPlayInBackground: false,
        shouldRouteThroughEarpiece: false,
      });
      permissionsGranted.current = true;
      return true;
    } catch { return false; }
  }, []);

  // ── Start recording ──────────────────────────────────────────────────────
  const startRecording = useCallback(async () => {
    try {
      if (audioRecorder.isRecording) await audioRecorder.stop();
      await audioRecorder.prepareToRecordAsync();
      audioRecorder.record();
      setVoicePhase('LISTENING');
    } catch (e) { console.error('[GuideVoice] Start recording failed:', e); }
  }, [audioRecorder]);

  // ── Transcribe + LLM query ───────────────────────────────────────────────
  const processRecording = useCallback(async () => {
    if (isProcessingRef.current) return;
    isProcessingRef.current = true;
    setVoicePhase('THINKING');

    try {
      await audioRecorder.stop();
      const uri = audioRecorder.uri;
      if (!uri) { isProcessingRef.current = false; startRecording(); return; }

      // 1. Transcribe audio
      const formData = new FormData();
      const fileUri = Platform.OS === 'ios' && !uri.startsWith('file://') ? `file://${uri}` : uri;
      const suffix = uri.split('.').pop()?.split('?')[0] || 'm4a';
      formData.append('file', { uri: fileUri, name: `audio.${suffix}`, type: `audio/${suffix === 'mp4' ? 'mp4' : 'm4a'}` } as any);

      const transcribeRes = await fetch(`${BACKEND_URL}/transcribe`, { method: 'POST', body: formData });
      if (!transcribeRes.ok) throw new Error('Transcription failed');
      const transcribeData = await transcribeRes.json();
      const query = (transcribeData.text || '').trim();

      if (!query) { isProcessingRef.current = false; startRecording(); return; }

      // 2. Build sliding window context (last 3 Q&A pairs = 6 turns)
      const slidingTurns = recentTurns.slice(-6);

      // 3. Call /mode/guide-ask (text-only LLM, NOT VLM)
      const askRes = await fetch(`${BACKEND_URL}/mode/guide-ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user_query: query,
          equipment: result.equipment,
          parts: result.parts.map(p => ({ name: p.name, description: p.description })),
          recent_turns: slidingTurns,
        }),
      });
      if (!askRes.ok) throw new Error('Guide ask failed');
      const answer = await askRes.json();

      // 4. Update sliding window conversation history
      const assistantContent = answer.response_type === 'steps'
        ? answer.steps?.map((s: VoiceStep) => `Step ${s.stepNumber}: ${s.description}`).join('. ') || ''
        : answer.text || '';

      setRecentTurns(prev => [
        ...prev.slice(-5),  // keep last 5 turns before adding new pair
        { role: 'user', content: query },
        { role: 'assistant', content: assistantContent },
      ]);

      // 5. Set answer state and speak
      const normalizedAnswer: VoiceAnswer = {
        type: answer.response_type === 'steps' ? 'steps' : 'message',
        query,
        text: answer.text,
        steps: answer.steps,
      };
      setVoiceAnswer(normalizedAnswer);
      setVoiceStepIndex(0);
      setVoicePhase('ANSWERING');

      // Speak the first step or the message
      Speech.stop();
      if (normalizedAnswer.type === 'steps' && normalizedAnswer.steps?.[0]) {
        const s = normalizedAnswer.steps[0];
        Speech.speak(`Step 1. ${s.title}. ${s.description}`, { rate: 0.92 });
      } else if (normalizedAnswer.text) {
        Speech.speak(normalizedAnswer.text, { rate: 0.92 });
      }

    } catch (err) {
      console.error('[GuideVoice] Processing error:', err);
      setVoicePhase('IDLE');
    } finally {
      isProcessingRef.current = false;
    }
  }, [audioRecorder, recentTurns, result]);

  // ── Metering for soundwave visualization ───────────────────────────────────
  const meteringLevel = recorderState.metering ?? -160;
  const phaseLabel =
    voicePhase === 'LISTENING' ? 'Listening...' :
    voicePhase === 'THINKING'  ? 'Thinking...'  : 'Done';
  const phaseSub =
    voicePhase === 'LISTENING' ? "Speak naturally, I'll listen" :
    voicePhase === 'THINKING'  ? 'Processing your question...' : '';
  const ringColor =
    voicePhase === 'LISTENING' ? '#3B82F6' :
    voicePhase === 'THINKING'  ? '#8B5CF6' : '#10B981';

  // ── Stop voice ────────────────────────────────────────────────────────────
  const stopVoice = useCallback(async () => {
    sessionActiveRef.current = false;
    isProcessingRef.current = false;
    Speech.stop();
    try { if (audioRecorder.isRecording) await audioRecorder.stop(); } catch {}
    setVoicePhase('IDLE');
  }, [audioRecorder]);

  // ── Start voice session ────────────────────────────────────────────────────
  const startVoice = useCallback(async () => {
    const ok = await ensurePermissions();
    if (!ok) return;
    sessionActiveRef.current = true;
    setVoiceAnswer(null);
    await startRecording();
  }, [ensurePermissions, startRecording]);

  // ── Navigation: submit when LISTENING, stop when ANSWERING ────────────────
  // Auto-submit after silence — we use a simple 3-second button tap for simplicity.
  // In LISTENING phase, a second tap on the mic button submits.
  const onMicPress = useCallback(async () => {
    if (voicePhase === 'LISTENING') {
      await processRecording();
    } else if (voicePhase === 'IDLE' || voicePhase === 'ANSWERING') {
      await startVoice();
    }
  }, [voicePhase, processRecording, startVoice]);

  // ── Navigating voice steps ─────────────────────────────────────────────────
  const goToVoiceStep = useCallback((idx: number) => {
    if (!voiceAnswer?.steps) return;
    const clamped = Math.max(0, Math.min(idx, voiceAnswer.steps.length - 1));
    setVoiceStepIndex(clamped);
    const s = voiceAnswer.steps[clamped];
    Speech.stop();
    Speech.speak(`Step ${s.stepNumber}. ${s.title}. ${s.description}`, { rate: 0.92 });
  }, [voiceAnswer]);

  // ── Component navigation ───────────────────────────────────────────────────
  const selectedPart = result.parts[selectedPartIndex];
  const handlePrev = () => setSelectedPartIndex(i => (i - 1 + result.parts.length) % result.parts.length);
  const handleNext = () => setSelectedPartIndex(i => (i + 1) % result.parts.length);

  const vlmBadgeColor =
    result.vlm_used === 'mistral' ? '#22c55e' :
    result.vlm_used === 'groq'   ? '#fb923c' : '#a855f7';

  // ── Currently showing voice UI? ────────────────────────────────────────────
  const showVoiceOverlay = voicePhase === 'LISTENING' || voicePhase === 'THINKING';

  return (
    <View style={styles.root}>
      {/* ── Image + Overlaid Labels ──────────────────────────────────── */}
      <View style={styles.imageContainer} onLayout={onContainerLayout}>
        <View style={styles.ambientGlow} />
        <Image
          source={{ uri: `data:image/png;base64,${result.transparent_png_b64}` }}
          style={StyleSheet.absoluteFill}
          resizeMode="contain"
        />

        {/* SVG Drawing layer for outlines, dots, and connector lines */}
        {containerSize.width > 0 && imageRect.imgWidth > 0 && (
          <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
            {result.parts.map((part, i) => {
              const polyInfo = partPolygon[i];
              const pos = resolvedLabels[i];
              if (!polyInfo || !pos) return null;

              const isSelected = selectedPartIndex === i;

              // Green glow theme colors matching the mockup
              const strokeColor = isSelected ? '#10B981' : 'rgba(16, 185, 129, 0.4)';
              const strokeWidth = isSelected ? 2.5 : 1.5;
              const dashArray = isSelected ? undefined : [4, 4];
              const dotColor = '#10B981';
              const dotRadius = isSelected ? 5 : 4;

              // Target point on the pill's dot (offset by 15px inside left of pill)
              const targetX = pos.left + 15;
              const targetY = pos.top + 16;

              return (
                <React.Fragment key={`svg-${part.name}-${i}`}>
                  {/* Outline polygon */}
                  <SvgPolygon
                    points={polyInfo.pointsStr}
                    fill={isSelected ? 'rgba(16, 185, 129, 0.08)' : 'rgba(16, 185, 129, 0.005)'}
                    stroke={strokeColor}
                    strokeWidth={strokeWidth}
                    strokeDasharray={dashArray}
                    opacity={isSelected ? 1.0 : 0.18}
                  />

                  {/* Centroid/anchor dot */}
                  <SvgCircle
                    cx={polyInfo.centroidX}
                    cy={polyInfo.centroidY}
                    r={dotRadius}
                    fill={dotColor}
                    stroke="#080d1a"
                    strokeWidth={1}
                    opacity={isSelected ? 1.0 : 0.25}
                  />

                  {/* Centroid outer ring */}
                  <SvgCircle
                    cx={polyInfo.centroidX}
                    cy={polyInfo.centroidY}
                    r={dotRadius + 4}
                    fill="none"
                    stroke={strokeColor}
                    strokeWidth={1}
                    opacity={isSelected ? 0.8 : 0.12}
                  />

                  {/* Connector line to the pill dot */}
                  <SvgLine
                    x1={polyInfo.centroidX}
                    y1={polyInfo.centroidY}
                    x2={targetX}
                    y2={targetY}
                    stroke={strokeColor}
                    strokeWidth={1.2}
                    strokeDasharray={[2, 2]}
                    opacity={isSelected ? 0.9 : 0.10}
                  />
                </React.Fragment>
              );
            })}
          </Svg>
        )}

        {containerSize.width > 0 && imageRect.imgWidth > 0 &&
          result.parts.map((part, i) => {
            const pos = resolvedLabels[i];
            if (!pos) return null;
            return (
              <ComponentLabel
                key={`${part.name}-${i}`}
                part={part}
                index={i}
                pillLeft={pos.left}
                pillTop={pos.top}
                isSelected={selectedPartIndex === i}
                onPress={() => { setSelectedPartIndex(i); setVoiceAnswer(null); }}
              />
            );
          })
        }
      </View>

      {/* ── Docked Bottom Sheet ──────────────────────────────────────── */}
      <View style={styles.dockedSheet}>
        <View style={styles.sheetHandle} />

        {/* ── Voice Listening Overlay (replaces content when active) ── */}
        {showVoiceOverlay && (
          <View style={styles.voiceOverlay}>
            <View style={styles.circleWrap}>
              <PulseRing color={ringColor} />
              <View style={[styles.innerCircle, { borderColor: ringColor }]}>
                {voicePhase === 'LISTENING' && (
                  <View style={styles.barsRow}>
                    {[14, 26, 36, 26, 14].map((h, i) => (
                      <SoundwaveBar key={i} height={h} delay={i * 30} />
                    ))}
                  </View>
                )}
                {voicePhase === 'THINKING' && (
                  <Text style={styles.dotsText}>···</Text>
                )}
              </View>
            </View>

            <Text style={[styles.phaseLabel, { color: ringColor }]}>{phaseLabel}</Text>
            <Text style={styles.phaseSub}>{phaseSub}</Text>

            <Pressable
              style={styles.stopBtn}
              onPress={stopVoice}
            >
              <Square size={12} color="#EF4444" fill="#EF4444" />
              <Text style={styles.stopBtnText}>Stop</Text>
            </Pressable>
          </View>
        )}

        {/* ── Voice Answer: Steps Response ── */}
        {!showVoiceOverlay && voiceAnswer?.type === 'steps' && voiceAnswer.steps && (
          <View style={styles.sheetContent}>
            {/* Query pill */}
            <View style={styles.queryPill}>
              <Mic color="#10B981" size={11} />
              <Text style={styles.queryPillText} numberOfLines={1}>{voiceAnswer.query}</Text>
            </View>

            {/* Step header */}
            <View style={styles.detailsHeader}>
              <Text style={styles.detailsPartTitle}>{voiceAnswer.steps[voiceStepIndex]?.title}</Text>
              <Text style={styles.indexIndicator}>
                {voiceStepIndex + 1} / {voiceAnswer.steps.length}
              </Text>
            </View>

            {/* Step description */}
            <Text style={styles.detailsDesc}>{voiceAnswer.steps[voiceStepIndex]?.description}</Text>

            <View style={styles.statusDivider} />

            {/* Footer: step navigation arrows + mic again */}
            <View style={styles.detailsFooter}>
              <Pressable
                onPress={() => { stopVoice(); startVoice(); }}
                style={styles.askAgainBtn}
              >
                <Mic color="#10B981" size={14} />
                <Text style={styles.askAgainText}>Ask another</Text>
              </Pressable>

              <View style={styles.arrowControls}>
                <Pressable
                  onPress={() => goToVoiceStep(voiceStepIndex - 1)}
                  style={[styles.controlArrowBtn, voiceStepIndex === 0 && styles.controlArrowBtnDim]}
                  disabled={voiceStepIndex === 0}
                >
                  <ArrowLeft color="#fff" size={16} />
                </Pressable>
                <Pressable
                  onPress={() => goToVoiceStep(voiceStepIndex + 1)}
                  style={[styles.controlArrowBtn, voiceStepIndex === (voiceAnswer.steps.length - 1) && styles.controlArrowBtnDim]}
                  disabled={voiceStepIndex === (voiceAnswer.steps.length - 1)}
                >
                  <ArrowRight color="#fff" size={16} />
                </Pressable>
              </View>
            </View>
          </View>
        )}

        {/* ── Voice Answer: Simple Message ── */}
        {!showVoiceOverlay && voiceAnswer?.type === 'message' && (
          <View style={styles.sheetContent}>
            <View style={styles.queryPill}>
              <Mic color="#10B981" size={11} />
              <Text style={styles.queryPillText} numberOfLines={1}>{voiceAnswer.query}</Text>
            </View>

            <View style={styles.messageCard}>
              <Text style={styles.messageText}>{voiceAnswer.text}</Text>
            </View>

            <View style={styles.statusDivider} />

            <View style={styles.detailsFooter}>
              <View style={styles.statusBadge}>
                <View style={[styles.statusDot, { backgroundColor: '#10B981' }]} />
                <Text style={styles.statusText}>Current Status: Operational</Text>
              </View>
              <Pressable
                onPress={() => { stopVoice(); startVoice(); }}
                style={styles.micSmallBtn}
              >
                <Mic color="#10B981" size={16} />
              </Pressable>
            </View>
          </View>
        )}

        {/* ── Default: Component Details (Explain-mode style) ── */}
        {!showVoiceOverlay && !voiceAnswer && selectedPart && (
          <View style={styles.sheetContent}>
            <View style={styles.detailsHeader}>
              <Text style={styles.detailsPartTitle}>{selectedPart.name}</Text>
              <Text style={styles.indexIndicator}>
                {selectedPartIndex + 1} / {result.parts.length}
              </Text>
            </View>

            <Text style={styles.detailsDesc}>
              {selectedPart.description || 'No description available.'}
            </Text>

            <View style={styles.statusDivider} />

            <View style={styles.detailsFooter}>
              <View style={styles.statusBadge}>
                <View style={[styles.statusDot, { backgroundColor: '#10B981' }]} />
                <Text style={styles.statusText}>Current Status: Operational</Text>
              </View>
              <View style={styles.arrowControls}>
                <Pressable onPress={handlePrev} style={styles.controlArrowBtn}>
                  <ArrowLeft color="#fff" size={16} />
                </Pressable>
                <Pressable onPress={handleNext} style={styles.controlArrowBtn}>
                  <ArrowRight color="#fff" size={16} />
                </Pressable>
              </View>
            </View>
          </View>
        )}

        {/* ── Mic button + Re-scan row ── */}
        <View style={styles.buttonRow}>
          <Pressable
            onPress={onMicPress}
            style={[
              styles.micMainBtn,
              voicePhase === 'LISTENING' && styles.micMainBtnActive,
            ]}
          >
            <Mic color={voicePhase === 'LISTENING' ? '#080d1a' : '#10B981'} size={16} />
            <Text style={[styles.micMainBtnText, voicePhase === 'LISTENING' && styles.micMainBtnTextActive]}>
              {voicePhase === 'LISTENING' ? 'Tap to Submit' : 'Ask Voice Assistant'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => router.back()}
            style={styles.btnSecondary}
          >
            <Text style={styles.btnSecondaryText}>Re-scan</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: 'transparent' },

  // ── Top bar ────────────────────────────────────────────────────────────────
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.07)',
  },
  equipmentName: {
    flex: 1, color: '#fff', fontSize: 15, fontWeight: '600', letterSpacing: 0.2, marginRight: 10,
  },
  vlmBadge: {
    flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 20,
    paddingHorizontal: 10, paddingVertical: 4, gap: 5, backgroundColor: 'rgba(8,13,26,0.7)',
  },
  vlmDot: { width: 6, height: 6, borderRadius: 3 },
  vlmText: { fontSize: 11, fontWeight: '600', letterSpacing: 0.3 },

  // ── Image area ─────────────────────────────────────────────────────────────
  imageContainer: { flex: 1, position: 'relative', backgroundColor: 'transparent' },
  ambientGlow: {
    position: 'absolute', alignSelf: 'center', top: '25%',
    width: 280, height: 280, borderRadius: 140, backgroundColor: 'rgba(16,185,129,0.05)',
  },

  // ── Docked bottom sheet ────────────────────────────────────────────────────
  dockedSheet: {
    backgroundColor: 'rgba(10, 16, 30, 0.97)',
    borderTopWidth: 1.2, borderTopColor: 'rgba(255,255,255,0.09)',
    borderTopLeftRadius: 24, borderTopRightRadius: 24,
    paddingTop: 8, paddingBottom: 24, paddingHorizontal: 16,
    minHeight: 240,
  },
  sheetHandle: {
    width: 36, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.18)',
    alignSelf: 'center', marginBottom: 14,
  },
  sheetContent: { gap: 10 },

  // ── Voice overlay ──────────────────────────────────────────────────────────
  voiceOverlay: {
    alignItems: 'center',
    paddingVertical: 8,
    gap: 6,
  },
  circleWrap: {
    width: 110, height: 110, alignItems: 'center', justifyContent: 'center', marginBottom: 8,
  },
  innerCircle: {
    width: 80, height: 80, borderRadius: 40, borderWidth: 2,
    alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.04)',
  },
  barsRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  dotsText: { color: '#A78BFA', fontSize: 26, letterSpacing: 4, fontWeight: '700' },
  phaseLabel: { fontSize: 18, fontWeight: '700', letterSpacing: 0.3 },
  phaseSub: { fontSize: 13, color: 'rgba(255,255,255,0.45)' },
  stopBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingHorizontal: 24, paddingVertical: 10, borderRadius: 24,
    backgroundColor: 'rgba(239,68,68,0.12)',
    borderWidth: 1, borderColor: 'rgba(239,68,68,0.35)',
    marginTop: 4,
  },
  stopBtnText: { color: '#EF4444', fontWeight: '600', fontSize: 14 },

  // ── Component detail and answer shared ────────────────────────────────────
  detailsHeader: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
  },
  detailsPartTitle: { color: '#fff', fontSize: 18, fontWeight: '800', letterSpacing: 0.3 },
  indexIndicator: { color: 'rgba(255,255,255,0.4)', fontSize: 13, fontWeight: '600' },
  detailsDesc: {
    color: 'rgba(255,255,255,0.72)', fontSize: 14, lineHeight: 20, letterSpacing: 0.15, minHeight: 40,
  },
  statusDivider: { height: 1, backgroundColor: 'rgba(255,255,255,0.08)', marginVertical: 4 },
  detailsFooter: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
  },
  statusBadge: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  statusDot: { width: 7, height: 7, borderRadius: 3.5 },
  statusText: { color: 'rgba(255,255,255,0.85)', fontSize: 13, fontWeight: '600' },
  arrowControls: { flexDirection: 'row', gap: 8 },
  controlArrowBtn: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)',
    alignItems: 'center', justifyContent: 'center',
  },
  controlArrowBtnDim: { opacity: 0.35 },

  // ── Query chip ────────────────────────────────────────────────────────────
  queryPill: {
    flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start',
    backgroundColor: 'rgba(16,185,129,0.1)', borderWidth: 1, borderColor: 'rgba(16,185,129,0.25)',
    borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4,
  },
  queryPillText: { color: '#10B981', fontSize: 11, fontWeight: '600', maxWidth: 260 },

  // ── Simple message card ────────────────────────────────────────────────────
  messageCard: {
    backgroundColor: 'rgba(255,255,255,0.04)', borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.07)', borderRadius: 14, padding: 14,
  },
  messageText: { color: 'rgba(255,255,255,0.82)', fontSize: 14, lineHeight: 20 },

  // ── Ask again button ──────────────────────────────────────────────────────
  askAgainBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: 'rgba(16,185,129,0.08)', borderWidth: 1, borderColor: 'rgba(16,185,129,0.2)',
    borderRadius: 20, paddingHorizontal: 12, paddingVertical: 6,
  },
  askAgainText: { color: '#10B981', fontSize: 12, fontWeight: '600' },

  // ── Mic small button ───────────────────────────────────────────────────────
  micSmallBtn: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: 'rgba(16,185,129,0.1)', borderWidth: 1, borderColor: 'rgba(16,185,129,0.25)',
    alignItems: 'center', justifyContent: 'center',
  },

  // ── Button row ────────────────────────────────────────────────────────────
  buttonRow: { marginTop: 14, flexDirection: 'row', gap: 10 },
  micMainBtn: {
    flex: 1, height: 46, borderRadius: 12, flexDirection: 'row',
    alignItems: 'center', justifyContent: 'center', gap: 8,
    backgroundColor: 'rgba(16,185,129,0.08)',
    borderWidth: 1.2, borderColor: 'rgba(16,185,129,0.35)',
  },
  micMainBtnActive: {
    backgroundColor: '#10B981',
  },
  micMainBtnText: { color: '#10B981', fontSize: 13, fontWeight: '700' },
  micMainBtnTextActive: { color: '#080d1a' },
  btnSecondary: {
    height: 46, borderRadius: 12, paddingHorizontal: 14,
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)',
    alignItems: 'center', justifyContent: 'center',
  },
  btnSecondaryText: { color: '#fff', fontSize: 13, fontWeight: '700' },
});
