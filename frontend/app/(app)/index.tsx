import React, { useEffect } from 'react';
import { View, StyleSheet, Text, Pressable } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { CameraView } from '../../components/camera/CameraView';
import { StatusCapsule } from '../../components/capsule/StatusCapsule';
import { LeftControls } from '../../components/ui/LeftControls';
import { useWsStore } from '../../store/wsStore';
import { useWorkflowStore } from '../../store/workflowStore';
import { BlurView } from 'expo-blur';
import Svg, { Circle } from 'react-native-svg';
import { GuideModeViewer } from '../../components/guide/GuideModeViewer';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft } from 'lucide-react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import type { GuideModeResult } from '../../src/types';

// ─── Scanning progress overlay ────────────────────────────────────────────────
function ScanningOverlay() {
  const { workflowState, scanningProgress, scanningStage } = useWorkflowStore();
  if (workflowState !== 'SCANNING') return null;

  const radius = 90;
  const stroke = 6;
  const normalizedRadius = radius - stroke * 2;
  const circumference = normalizedRadius * 2 * Math.PI;
  const strokeDashoffset = circumference - (scanningProgress / 100) * circumference;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <View style={styles.scanningContainer}>
        <BlurView intensity={25} tint="dark" style={styles.scanningBlur}>
          <View style={styles.progressCircle}>
            <Svg height={radius * 2} width={radius * 2} style={{ transform: [{ rotate: '-90deg' }] }}>
              <Circle stroke="rgba(255,255,255,0.08)" fill="transparent" strokeWidth={stroke} r={normalizedRadius} cx={radius} cy={radius} />
              <Circle
                stroke="#10B981" fill="transparent" strokeWidth={stroke}
                strokeDasharray={`${circumference} ${circumference}`}
                strokeDashoffset={strokeDashoffset}
                strokeLinecap="round"
                r={normalizedRadius} cx={radius} cy={radius}
              />
            </Svg>
            <View style={styles.progressText}>
              <Text style={styles.progressPercent}>{scanningProgress}%</Text>
              <Text style={styles.progressLabel}>{scanningStage || 'Analyzing'}</Text>
            </View>
          </View>
          <Text style={styles.steadyText}>Keep camera steady for best results</Text>
        </BlurView>
      </View>
    </View>
  );
}

// ─── Guide Mode overlay (no navigation — camera stays live) ───────────────────
function GuideModeOverlay({ result, onDismiss }: { result: GuideModeResult; onDismiss: () => void }) {
  const insets = useSafeAreaInsets();
  return (
    <Animated.View entering={FadeIn.duration(280)} exiting={FadeOut.duration(200)} style={styles.guideOverlay}>
      <View style={[styles.guideTopBar, { paddingTop: insets.top + 8 }]}>
        <Pressable style={styles.guideBackBtn} onPress={onDismiss}>
          <ChevronLeft color="#fff" size={20} />
        </Pressable>
        <Text style={styles.guideTopTitle} numberOfLines={1}>{result.equipment}</Text>
        <View style={{ width: 38 }} />
      </View>
      <View style={{ flex: 1 }}>
        <GuideModeViewer result={result} />
      </View>
    </Animated.View>
  );
}

// ─── Main screen ──────────────────────────────────────────────────────────────
export default function CameraScreen() {
  const disconnect = useWsStore((s) => s.disconnect);
  const workflowState = useWorkflowStore((s) => s.workflowState);
  const setWorkflowState = useWorkflowStore((s) => s.setWorkflowState);
  const storeGuideResult = useWorkflowStore((s) => s.guideResult);

  const [guideResult, setGuideResult] = React.useState<GuideModeResult | null>(null);

  // Kill legacy WebSocket on mount
  useEffect(() => { disconnect(); }, []);

  // Auto-show guide overlay when scan + guide-detect both complete
  useEffect(() => {
    if (workflowState === 'GUIDE_READY' && storeGuideResult) {
      setWorkflowState('READY');
      setGuideResult(storeGuideResult);
    }
  }, [workflowState, storeGuideResult]);

  return (
    <GestureHandlerRootView style={styles.root}>
      <View style={styles.root}>
        {/* ── Always-on camera ── */}
        <CameraView />

        {/* ── HUD overlays ── */}
        <StatusCapsule />
        <LeftControls />
        <ScanningOverlay />

        {/* ── Guide Mode result overlay (no navigation, camera stays live) ── */}
        {guideResult && (
          <GuideModeOverlay
            result={guideResult}
            onDismiss={() => setGuideResult(null)}
          />
        )}
      </View>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000',
  },

  // ── Scanning overlay ──
  scanningContainer: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  scanningBlur: {
    padding: 30, borderRadius: 24, overflow: 'hidden', alignItems: 'center',
    backgroundColor: 'rgba(15, 18, 25, 0.45)',
    borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.08)',
  },
  progressCircle: { width: 180, height: 180, alignItems: 'center', justifyContent: 'center', position: 'relative' },
  progressText: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  progressPercent: { fontSize: 32, fontWeight: '800', color: '#fff' },
  progressLabel: {
    fontSize: 12, fontWeight: '600', color: 'rgba(255,255,255,0.4)',
    textTransform: 'uppercase', letterSpacing: 0.8, marginTop: 2,
  },
  steadyText: { fontSize: 13, color: 'rgba(255,255,255,0.7)', fontWeight: '500', marginTop: 18, textAlign: 'center' },

  // ── Guide overlay ──
  guideOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#000',
    zIndex: 10000,
    elevation: 10000,
    flex: 1,
  },
  guideTopBar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingBottom: 10,
    backgroundColor: 'rgba(0,0,0,0.72)',
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: 'rgba(255,255,255,0.07)',
    zIndex: 20,
  },
  guideBackBtn: {
    width: 38, height: 38, borderRadius: 19,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center', justifyContent: 'center',
  },
  guideTopTitle: {
    flex: 1, color: '#fff', fontSize: 15, fontWeight: '600',
    textAlign: 'center', letterSpacing: 0.3,
  },
});
