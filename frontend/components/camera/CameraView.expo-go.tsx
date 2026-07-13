import React, { useEffect, useRef, useCallback, useState } from 'react';
import { StyleSheet, Text, View, Image, AppState, AppStateStatus, ActivityIndicator } from 'react-native';
import { CameraView as ExpoCamera, useCameraPermissions } from 'expo-camera';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withRepeat,
  withTiming,
  Easing,
  FadeIn,
  FadeOut,
} from 'react-native-reanimated';
import { useWorkflowStore } from '../../store/workflowStore';
import { useSceneStore } from '../../store/sceneStore';
import { useWsStore } from '../../store/wsStore';
import { AROverlayLayer } from '../ar/AROverlayLayer';
import { Gyroscope } from 'expo-sensors';
import { arOffsetX, arOffsetY } from '../../store/arTrackingStore';

// ── Futuristic Scanning Laser Component ────────────────────────────────────────
function ScanningLaser({ active }: { active: boolean }) {
  const translateY = useSharedValue(0);

  useEffect(() => {
    if (active) {
      translateY.value = 0;
      translateY.value = withRepeat(
        withTiming(1, { duration: 1600, easing: Easing.inOut(Easing.ease) }),
        -1,
        true
      );
    } else {
      translateY.value = 0;
    }
  }, [active]);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value * 600 }],
  }));

  if (!active) return null;

  return (
    <Animated.View
      entering={FadeIn.duration(250)}
      exiting={FadeOut.duration(250)}
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
    >
      <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(59, 130, 246, 0.04)' }]} />
      <Animated.View style={[styles.laserLine, animatedStyle]}>
        <View style={styles.laserGlow} />
      </Animated.View>
    </Animated.View>
  );
}

// ── Camera initializing placeholder ───────────────────────────────────────────
function CameraInitOverlay() {
  return (
    <View style={styles.initOverlay} pointerEvents="none">
      <ActivityIndicator color="#10B981" size="large" />
      <Text style={styles.initText}>Starting Camera…</Text>
    </View>
  );
}

// ── Main CameraView component ──────────────────────────────────────────────────
export function CameraView() {
  const [permission, requestPermission] = useCameraPermissions();
  const { facing, torchEnabled, setCameraRef, workflowState } = useWorkflowStore();
  const { analysisStatus, reset: resetScene } = useSceneStore();

  // ── Camera key — only bumped on AppState resume (not during scans) ──────────
  const [cameraKey, setCameraKey] = useState(0);

  // ── Camera ready state — drives the loading overlay ─────────────────────────
  const [isCameraReady, setIsCameraReady] = useState(false);
  const isCameraReadyRef = useRef(false);

  // Reset ready flags when camera remounts
  useEffect(() => {
    setIsCameraReady(false);
    isCameraReadyRef.current = false;
  }, [cameraKey]);

  // ── Layout measurement — defer rendering camera until layout size is known ──
  const [layoutMeasured, setLayoutMeasured] = useState(false);
  const onLayout = useCallback((e: any) => {
    const { width, height } = e.nativeEvent.layout;
    if (width > 0 && height > 0) {
      setLayoutMeasured(true);
      console.log(`[FixSight] Camera Layout Measured: ${width}x${height}`);
    }
  }, []);

  // ── AppState: remount camera when app comes back to foreground ───────────────
  // This is the ONLY place we remount. Scans no longer remount the camera.
  useEffect(() => {
    const handleAppStateChange = (nextState: AppStateStatus) => {
      if (nextState === 'active') {
        console.log('[FixSight] App foregrounded — restarting camera…');
        isCameraReadyRef.current = false;
        setIsCameraReady(false);
        setCameraKey((k) => k + 1);
      }
    };
    const sub = AppState.addEventListener('change', handleAppStateChange);
    return () => sub.remove();
  }, []);

  // ── Snapshot: shown while APIs are running after a scan ──────────────────────
  const [capturedUri, setCapturedUri] = useState<string | null>(null);

  // Clear snapshot once scan finishes
  useEffect(() => {
    const isActive = analysisStatus === 'analyzing' || workflowState === 'SCANNING';
    if (!isActive) setCapturedUri(null);
  }, [analysisStatus, workflowState]);

  // ── waitUntilCameraReady ─────────────────────────────────────────────────────
  const waitUntilCameraReady = useCallback(async (timeoutMs = 4000) => {
    const start = Date.now();
    while (!isCameraReadyRef.current) {
      if (Date.now() - start > timeoutMs) {
        console.warn('[FixSight] Camera ready timeout — proceeding anyway');
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
  }, []);

  // ── Camera ref adapter ───────────────────────────────────────────────────────
  const localCameraRef = useRef<any>(null);

  const onCameraRef = useCallback((ref: any) => {
    localCameraRef.current = ref;
    if (ref) {
      const adapterRef = {
        takePhoto: async () => {
          console.log('[FixSight] Capturing frame…');
          await waitUntilCameraReady();
          const photo = await ref.takePictureAsync({
            quality: 0.5,
            base64: true,
            skipProcessing: false,
            shutterSound: false,
          });
          if (!photo) throw new Error('Camera capture failed');

          // Freeze UI with snapshot while APIs process (no camera remount)
          setCapturedUri(photo.uri);

          return {
            path: photo.uri.replace('file://', ''),
            base64: photo.base64,
          };
        },
      };
      setCameraRef(adapterRef);
    } else {
      setCameraRef(null);
    }
  }, [setCameraRef, waitUntilCameraReady]);

  // ── Permissions ──────────────────────────────────────────────────────────────
  useEffect(() => {
    if (permission && !permission.granted && permission.canAskAgain) {
      requestPermission();
    }
  }, [permission, requestPermission]);

  // ── Gyroscope tracking for AR overlays ───────────────────────────────────────
  useEffect(() => {
    Gyroscope.setUpdateInterval(16);
    const sub = Gyroscope.addListener((data) => {
      const scale = 500;
      arOffsetX.value = arOffsetX.value - (data.y * 0.016) * scale;
      arOffsetY.value = arOffsetY.value + (data.x * 0.016) * scale;
    });
    return () => {
      sub.remove();
      arOffsetX.value = 0;
      arOffsetY.value = 0;
    };
  }, []);

  // ── Watchdog timer ───────────────────────────────────────────────────────────
  useEffect(() => {
    if (analysisStatus !== 'analyzing') return;
    const t = setTimeout(() => {
      resetScene();
      useWorkflowStore.getState().reset();
      console.warn('[FixSight] Analysis timed out (30s) — resetting');
    }, 30000);
    return () => clearTimeout(t);
  }, [analysisStatus, resetScene]);

  // ── Permission gates ─────────────────────────────────────────────────────────
  if (!permission) {
    return (
      <View style={styles.container}>
        <ActivityIndicator color="#10B981" />
        <Text style={styles.text}>Requesting Camera Permission…</Text>
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <View style={styles.container}>
        <Text style={styles.text}>Camera permission is required to use this app.</Text>
      </View>
    );
  }

  const isAnalyzing = analysisStatus === 'analyzing';

  return (
    <View style={StyleSheet.absoluteFill} onLayout={onLayout}>
      {layoutMeasured && (
        <>
          {/* ── Always-on camera ── */}
          <ExpoCamera
            key={`cam-${cameraKey}`}
            ref={onCameraRef}
            style={StyleSheet.absoluteFill}
            facing={facing}
            enableTorch={torchEnabled}
            onCameraReady={() => {
              isCameraReadyRef.current = true;
              setIsCameraReady(true);
              console.log('[FixSight] Camera ready ✓');
            }}
          />

          {/* ── Loading overlay while camera hardware inits ── */}
          {!isCameraReady && <CameraInitOverlay />}

          {/* ── Frozen snapshot during API processing ── */}
          {capturedUri && isCameraReady && (
            <Image
              source={{ uri: capturedUri }}
              style={StyleSheet.absoluteFill}
              resizeMode="cover"
            />
          )}

          {/* ── AR overlays ── */}
          <AROverlayLayer />

          {/* ── Scan laser animation ── */}
          <ScanningLaser active={isAnalyzing} />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  text: { color: 'rgba(255,255,255,0.5)', fontSize: 14 },

  // ── Camera init overlay ──
  initOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#000',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
  },
  initText: {
    color: 'rgba(255,255,255,0.4)',
    fontSize: 13,
    fontWeight: '500',
    letterSpacing: 0.4,
  },

  // ── Scan laser ──
  laserLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 3,
    backgroundColor: '#3b82f6',
    shadowColor: '#3b82f6',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.8,
    shadowRadius: 10,
    elevation: 8,
    zIndex: 99,
  },
  laserGlow: {
    position: 'absolute',
    top: -24,
    left: 0,
    right: 0,
    height: 24,
    backgroundColor: 'rgba(59, 130, 246, 0.12)',
  },
});
