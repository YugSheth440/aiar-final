import React, { useRef, useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  Alert,
  useWindowDimensions,
  ActivityIndicator,
  StatusBar,
  Image,
} from 'react-native';
import { CameraView as ExpoCamera, useCameraPermissions } from 'expo-camera';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withRepeat,
  withSequence,
  withTiming,
  withSpring,
  FadeIn,
  FadeOut,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import Svg, { Circle } from 'react-native-svg';
import * as Haptics from 'expo-haptics';
import { ChevronLeft } from 'lucide-react-native';
import { detectEquipment } from '../../src/api/guideMode';
import { GuideModeViewer } from '../../components/guide/GuideModeViewer';
import type { GuideModeResult } from '../../src/types';
import { useWorkflowStore } from '../../store/workflowStore';


// ── Step status for processing phase ────────────────────────────────────────
type StepStatus = 'pending' | 'active' | 'done';

interface ProcessingStep {
  label: string;
  status: StepStatus;
}

// ── Corner bracket reticle for capture phase ─────────────────────────────────
function ScanReticle({ size = 240 }: { size?: number }) {
  const glowOpacity = useSharedValue(0.5);
  useEffect(() => {
    glowOpacity.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 900 }),
        withTiming(0.4, { duration: 900 })
      ),
      -1,
      false
    );
  }, []);
  const glowStyle = useAnimatedStyle(() => ({ opacity: glowOpacity.value }));

  const bLen = 28; // bracket arm length
  const bW   = 3;  // bracket arm thickness
  const col  = '#10B981';

  const corner = (top: number, left: number, rotX: number, rotY: number) => (
    <Animated.View
      style={[
        {
          position: 'absolute',
          top,
          left,
          width: bLen,
          height: bLen,
          borderTopWidth: bW,
          borderLeftWidth: bW,
          borderColor: col,
          borderTopLeftRadius: 3,
          transform: [{ scaleX: rotX }, { scaleY: rotY }],
        },
        glowStyle,
      ]}
    />
  );

  return (
    <View style={{ width: size, height: size, position: 'relative' }}>
      {corner(0, 0, 1, 1)}
      {corner(0, size - bLen, -1, 1)}
      {corner(size - bLen, 0, 1, -1)}
      {corner(size - bLen, size - bLen, -1, -1)}
    </View>
  );
}

// ── Spinning progress ring ─────────────────────────────────────────────────
function ProgressRing() {
  const rotation = useSharedValue(0);
  useEffect(() => {
    rotation.value = withRepeat(withTiming(360, { duration: 1200 }), -1, false);
  }, []);
  const ringStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${rotation.value}deg` }],
  }));

  const r = 46;
  const stroke = 5;
  const norm = r - stroke * 2;
  const circ = norm * 2 * Math.PI;

  return (
    <Animated.View style={[{ width: r * 2, height: r * 2 }, ringStyle]}>
      <Svg height={r * 2} width={r * 2}>
        <Circle
          stroke="rgba(255,255,255,0.08)"
          fill="transparent"
          strokeWidth={stroke}
          r={norm}
          cx={r}
          cy={r}
        />
        <Circle
          stroke="#10B981"
          fill="transparent"
          strokeWidth={stroke}
          strokeDasharray={`${circ * 0.7} ${circ * 0.3}`}
          strokeLinecap="round"
          r={norm}
          cx={r}
          cy={r}
        />
      </Svg>
    </Animated.View>
  );
}

// ── Processing screen ───────────────────────────────────────────────────────
function ProcessingScreen({ steps }: { steps: ProcessingStep[] }) {
  return (
    <Animated.View
      entering={FadeIn.duration(300)}
      exiting={FadeOut.duration(200)}
      style={styles.processingRoot}
    >
      <ProgressRing />
      <Text style={styles.processingTitle}>Analyzing Equipment</Text>
      <View style={styles.stepList}>
        {steps.map((step, i) => (
          <View key={i} style={styles.stepRow}>
            <View style={[
              styles.stepIcon,
              step.status === 'done'   && styles.stepIconDone,
              step.status === 'active' && styles.stepIconActive,
              step.status === 'pending'&& styles.stepIconPending,
            ]}>
              {step.status === 'done'    && <Text style={styles.stepCheck}>✓</Text>}
              {step.status === 'active'  && <ActivityIndicator size="small" color="#00d4ff" />}
              {step.status === 'pending' && <View style={styles.stepDotInner} />}
            </View>
            <Text style={[
              styles.stepLabel,
              step.status === 'pending' && { opacity: 0.35 },
              step.status === 'done'    && { opacity: 0.6 },
            ]}>
              {step.label}
            </Text>
          </View>
        ))}
      </View>
      <Text style={styles.processingHint}>Multi-VLM Fallback Active</Text>
    </Animated.View>
  );
}

// ── Main Screen ─────────────────────────────────────────────────────────────
export default function GuideModeScreen() {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<ExpoCamera>(null);

  type Phase = 'capture' | 'processing' | 'result';

  // ── Read cached results SYNCHRONOUSLY so the camera never mounts when
  // we already have a result from the main scan. Using getState() here
  // avoids the 'capture' → 'result' transition that would briefly open
  // the camera hardware and conflict with the main screen's camera.
  const _cachedResult = useWorkflowStore.getState().guideResult;
  const _cachedImage  = useWorkflowStore.getState().lastCapturedImageB64;

  const [phase, setPhase] = useState<Phase>(
    _cachedResult ? 'result' : 'capture'
  );
  const [result, setResult] = useState<GuideModeResult | null>(_cachedResult ?? null);
  const [capturedUri, setCapturedUri] = useState<string | null>(null);
  const [cameraKey, setCameraKey] = useState(0);
  const isCameraReadyRef = useRef(false);

  // Reset ready state when camera remounts
  useEffect(() => {
    isCameraReadyRef.current = false;
  }, [cameraKey]);

  const waitUntilCameraReady = async (timeoutMs = 3000) => {
    const start = Date.now();
    while (!isCameraReadyRef.current) {
      if (Date.now() - start > timeoutMs) {
        console.warn('[FixSight] Guide camera ready timeout — proceeding anyway');
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
  };

  const [steps, setSteps] = useState<ProcessingStep[]>([
    { label: 'Image captured',             status: 'pending' },
    { label: 'VLM analyzing equipment…',   status: 'pending' },
    { label: 'Locating visible parts…',    status: 'pending' },
  ]);

  // Scale animation for the Scan button
  const btnScale = useSharedValue(1);
  const btnStyle = useAnimatedStyle(() => ({ transform: [{ scale: btnScale.value }] }));

  const updateStep = (index: number, status: StepStatus) => {
    setSteps(prev => prev.map((s, i) => i === index ? { ...s, status } : s));
  };

  const lastCapturedImageB64 = useWorkflowStore(s => s.lastCapturedImageB64);
  const guideResult = useWorkflowStore(s => s.guideResult);

  // Transition instantly if Guide result is already cached from the main scan
  useEffect(() => {
    if (guideResult) {
      console.log('[FixSight] Loading cached Guide results instantly ✓');
      setResult(guideResult);
      setPhase('result');
    } else if (lastCapturedImageB64) {
      analyzeExistingImage(lastCapturedImageB64);
    }
  }, [guideResult, lastCapturedImageB64]);

  const analyzeExistingImage = async (imageB64: string) => {
    // Reset steps
    setSteps([
      { label: 'Image captured',             status: 'done' },
      { label: 'VLM analyzing equipment…',   status: 'active' },
      { label: 'Locating visible parts…',    status: 'pending' },
    ]);
    setPhase('processing');

    try {
      // Step 2 — API call (VLM + segmentation happen server-side)
      updateStep(2, 'active');
      const data = await detectEquipment(imageB64);

      updateStep(1, 'done');
      updateStep(2, 'done');

      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setResult(data);
      setPhase('result');

    } catch (err: any) {
      setPhase('capture');
      Alert.alert(
        'Detection Failed',
        err.message || 'An unexpected error occurred. Please try again.',
        [{ text: 'OK' }]
      );
    }
  };

  const captureAndAnalyze = async () => {
    if (!cameraRef.current) return;

    // Reset steps
    setSteps([
      { label: 'Image captured',             status: 'pending' },
      { label: 'VLM analyzing equipment…',   status: 'pending' },
      { label: 'Locating visible parts…',    status: 'pending' },
    ]);

    try {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

      await waitUntilCameraReady();

      // Step 1 — Capture photo WITH base64 directly (avoids FileSystem.EncodingType issue)
      // Use low quality (0.3) — the backend will re-compress to 768px anyway,
      // so we don't need a full-res 12MP photo here. This cuts the payload from ~5MB to ~200KB.
      const photo = await cameraRef.current.takePictureAsync({
        quality: 0.25,
        base64: true,
        skipProcessing: false,
      });

      // Freeze view with a static photo snapshot to avoid blackout
      setCapturedUri(photo.uri);
      setPhase('processing');
      updateStep(0, 'done');
      updateStep(1, 'active');

      const imageB64 = photo.base64;
      if (!imageB64) {
        throw new Error('Camera did not return image data. Please try again.');
      }

      // Step 2 — API call (VLM + segmentation happen server-side)
      updateStep(2, 'active');
      const data = await detectEquipment(imageB64);

      updateStep(1, 'done');
      updateStep(2, 'done');

      // Remount the camera to reset the Android hardware preview stream
      setCameraKey((k) => k + 1);

      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setResult(data);
      setPhase('result');

    } catch (err: any) {
      setCapturedUri(null);
      setPhase('capture');
      Alert.alert(
        'Detection Failed',
        err.message || 'An unexpected error occurred. Please try again.',
        [{ text: 'OK' }]
      );
    }
  };

  // ── Request camera permission ──────────────────────────────
  // Only require permission if we actually need the camera (i.e. phase is capture and no scan image exists)
  const needsCamera = phase === 'capture' && !lastCapturedImageB64;
  if (needsCamera) {
    if (!permission) return <View style={styles.root} />;
    if (!permission.granted) {
      return (
        <View style={[styles.root, styles.permissionScreen]}>
          <Text style={styles.permissionText}>Camera access is required for Guide Mode.</Text>
          <Pressable style={styles.permissionBtn} onPress={requestPermission}>
            <Text style={styles.permissionBtnText}>Grant Permission</Text>
          </Pressable>
        </View>
      );
    }
  }

  return (
    <View style={styles.root}>
      <StatusBar barStyle="light-content" />

      {/* Live camera background — only needed during capture/processing phases.
          In result phase it's unnecessary and conflicts with the main screen's camera. */}
      {phase !== 'result' && (
        <ExpoCamera
          key={`camera-${cameraKey}`}
          ref={cameraRef}
          style={StyleSheet.absoluteFill}
          facing="back"
          onCameraReady={() => {
            isCameraReadyRef.current = true;
            console.log('[FixSight] Guide Camera is ready ✓');
          }}
        />
      )}

      {/* Static snapshot placeholder to prevent blackout during hardware warm-up */}
      {capturedUri && phase !== 'result' && (
        <Image
          source={{ uri: capturedUri }}
          style={StyleSheet.absoluteFill}
          resizeMode="cover"
        />
      )}

      {/* ── PHASE: Capture ──────────────────────────────────── */}
      {phase === 'capture' && (
        <Animated.View entering={FadeIn.duration(300)} style={StyleSheet.absoluteFill}>
          {/* Dark overlay tint */}
          <View style={styles.cameraTint} />

          {/* Top bar */}
          <View style={[styles.topBar, { paddingTop: insets.top + 8 }]}>
            <Pressable style={styles.backBtn} onPress={() => router.back()}>
              <ChevronLeft color="#fff" size={20} />
            </Pressable>
            <Text style={styles.topTitle}>Guide Mode</Text>
            <View style={styles.topRight} />
          </View>

          {/* Scan reticle + hint */}
          <View style={styles.reticleContainer}>
            <ScanReticle size={Math.min(width * 0.65, 280)} />
            <Text style={styles.reticleHint}>Point at equipment and tap Scan</Text>
          </View>

          {/* Bottom — scan button */}
          <View style={[styles.bottomBar, { paddingBottom: insets.bottom + 20 }]}>
            <Text style={styles.supportText}>Supports 500+ equipment types</Text>
            <Pressable
              onPress={() => {
                btnScale.value = withSequence(
                  withTiming(0.93, { duration: 80 }),
                  withSpring(1, { damping: 10, stiffness: 260 })
                );
                captureAndAnalyze();
              }}
            >
              <Animated.View style={[styles.scanBtn, btnStyle]}>
                <Text style={styles.scanBtnText}>⬤  SCAN EQUIPMENT</Text>
              </Animated.View>
            </Pressable>
          </View>
        </Animated.View>
      )}

      {/* ── PHASE: Processing ───────────────────────────────── */}
      {phase === 'processing' && <ProcessingScreen steps={steps} />}

      {/* ── PHASE: Result ───────────────────────────────────── */}
      {phase === 'result' && result && (
        <Animated.View entering={FadeIn.duration(400)} style={StyleSheet.absoluteFill}>
          {/* Top bar with back button */}
          <View style={[styles.topBar, { paddingTop: insets.top + 8, zIndex: 10 }]}>
            <Pressable
              style={styles.backBtn}
              onPress={() => {
                if (lastCapturedImageB64) {
                  router.back();
                } else {
                  setResult(null);
                  setPhase('capture');
                }
              }}
            >
              <ChevronLeft color="#fff" size={20} />
            </Pressable>
            <Text style={styles.topTitle} numberOfLines={1}>
              {result.equipment}
            </Text>
            <View style={styles.topRight} />
          </View>
          {/* Full result viewer (takes remaining space) */}
          <View style={{ flex: 1 }}>
            <GuideModeViewer result={result} />
          </View>
        </Animated.View>
      )}
    </View>
  );
}

// ── Styles ───────────────────────────────────────────────────────────────────
const ACCENT = '#10B981';

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000',
  },

  // ── Top bar ──
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 10,
    backgroundColor: 'rgba(0, 0, 0, 0.72)',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.07)',
    zIndex: 20,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  topTitle: {
    flex: 1,
    color: '#fff',
    fontSize: 15,
    fontWeight: '600',
    textAlign: 'center',
    letterSpacing: 0.3,
  },
  topRight: {
    width: 36,
  },

  // ── Camera ──
  cameraTint: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0, 0, 0, 0.18)',
  },

  // ── Reticle ──
  reticleContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 20,
    marginTop: 80,
  },
  reticleHint: {
    color: 'rgba(255,255,255,0.7)',
    fontSize: 13,
    fontWeight: '500',
    letterSpacing: 0.3,
  },

  // ── Bottom bar ──
  bottomBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    alignItems: 'center',
    gap: 12,
    paddingTop: 20,
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  supportText: {
    color: 'rgba(255,255,255,0.3)',
    fontSize: 11,
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  scanBtn: {
    backgroundColor: ACCENT,
    paddingHorizontal: 36,
    paddingVertical: 16,
    borderRadius: 50,
    shadowColor: ACCENT,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.7,
    shadowRadius: 16,
    elevation: 10,
  },
  scanBtnText: {
    color: '#000',
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 1.2,
  },

  // ── Processing ──
  processingRoot: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 24,
    backgroundColor: 'rgba(0, 0, 0, 0.85)',
    paddingHorizontal: 32,
  },
  processingTitle: {
    color: '#fff',
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  stepList: {
    width: '100%',
    gap: 14,
    marginTop: 8,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  stepIcon: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
  },
  stepIconDone: {
    borderColor: '#22c55e',
    backgroundColor: 'rgba(34,197,94,0.12)',
  },
  stepIconActive: {
    borderColor: ACCENT,
    backgroundColor: 'rgba(16,185,129,0.08)',
  },
  stepIconPending: {
    borderColor: 'rgba(255,255,255,0.15)',
    backgroundColor: 'transparent',
  },
  stepCheck: {
    color: '#22c55e',
    fontSize: 13,
    fontWeight: '700',
  },
  stepDotInner: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: 'rgba(255,255,255,0.2)',
  },
  stepLabel: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '500',
    letterSpacing: 0.2,
  },
  processingHint: {
    color: 'rgba(255,255,255,0.2)',
    fontSize: 11,
    letterSpacing: 0.5,
    textTransform: 'uppercase',
    marginTop: 8,
  },

  // ── Permission ──
  permissionScreen: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 20,
  },
  permissionText: {
    color: 'rgba(255,255,255,0.7)',
    fontSize: 15,
    textAlign: 'center',
    paddingHorizontal: 32,
  },
  permissionBtn: {
    backgroundColor: ACCENT,
    paddingHorizontal: 28,
    paddingVertical: 12,
    borderRadius: 50,
  },
  permissionBtnText: {
    color: '#000',
    fontSize: 14,
    fontWeight: '700',
  },
});
